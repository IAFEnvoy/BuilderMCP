use flate2::{Compression, bufread::GzDecoder, write::GzEncoder};
use nucleation::{
    BlockState, Region, UniversalSchematic,
    block_entity::BlockEntity,
    dataconverter::block_state_keys,
    formats::{
        limits::DecodeLimits,
        litematic::{from_litematic_bounded, to_litematic_with_compression},
    },
    nbt::{
        Endian, NbtMap, NbtValue,
        io::{NbtReadLimits, read_nbt_with_limits},
    },
};
use quartz_nbt::io::{Flavor, write_nbt};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    io::{self, BufWriter, Cursor, Read, Write},
};

mod bedrock;
mod block_entities;
mod java_entities;
mod raw_nbt;

pub const MAX_STRUCTURE_BYTES: usize = 128 * 1024 * 1024;
const MAX_COORDINATE: i32 = 1_000_000;
const MAX_LITEMATIC_VOLUME: usize = 16_000_000;
const DEFAULT_DATA_VERSION: i32 = 3955;
const DEFAULT_NAME: &str = "未命名建筑";
const BUILDER_METADATA_TAG: &str = "BuilderMCP";
const NBT_LIMITS: NbtReadLimits = NbtReadLimits {
    max_depth: 128,
    max_string_bytes: u16::MAX as usize,
    max_collection_items: MAX_STRUCTURE_BYTES / 8,
    max_nodes: 4_000_000,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StructureFormat {
    Nbt,
    Litematic,
    Mcstructure,
}

impl StructureFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Nbt => "nbt",
            Self::Litematic => "litematic",
            Self::Mcstructure => "mcstructure",
        }
    }
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Structure {
    version: u8,
    name: String,
    data_version: i32,
    blocks: Vec<PlacedBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    edit_bounds: Option<EditBounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bedrock_entities: Option<bedrock::WorldEntities>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    java_entities: Vec<java_entities::WorldEntity>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct EditBounds {
    min: [i32; 3],
    max: [i32; 3],
}

impl EditBounds {
    fn from_size(min: [i32; 3], size: [i32; 3]) -> Result<Option<Self>, String> {
        if size.iter().any(|&edge| edge <= 0) {
            return Ok(None);
        }
        let mut max = min;
        for axis in 0..3 {
            max[axis] = min[axis]
                .checked_add(size[axis] - 1)
                .ok_or("结构尺寸超出编辑器范围。")?;
        }
        let bounds = Self { min, max };
        bounds.validate()?;
        Ok(Some(bounds))
    }

    fn validate(self) -> Result<(), String> {
        check_position(self.min)?;
        check_position(self.max)?;
        if !self.contains(self.min) {
            return Err("结构边界无效。".into());
        }
        Ok(())
    }

    fn contains(self, pos: [i32; 3]) -> bool {
        (0..3).all(|axis| (self.min[axis]..=self.max[axis]).contains(&pos[axis]))
    }

    fn union(self, other: Self) -> Self {
        Self {
            min: std::array::from_fn(|axis| self.min[axis].min(other.min[axis])),
            max: std::array::from_fn(|axis| self.max[axis].max(other.max[axis])),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JavaTemplate {
    size: [i32; 3],
    data_version: i32,
    blocks: Vec<PlacedBlock>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct PlacedBlock {
    pos: [i32; 3],
    state: SceneBlockState,
    #[serde(
        default,
        rename = "blockEntity",
        skip_serializing_if = "Option::is_none"
    )]
    block_entity: Option<Box<block_entities::BlockEntityData>>,
    #[serde(default, rename = "rawNbt", skip_serializing_if = "Option::is_none")]
    raw_nbt: Option<Box<raw_nbt::RawNbt>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
struct SceneBlockState {
    name: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    properties: BTreeMap<String, String>,
}

impl SceneBlockState {
    fn from_parts(mut name: String, properties: BTreeMap<String, String>) -> Result<Self, String> {
        if !name.contains(':') {
            name = format!("minecraft:{name}");
        }
        let state = Self { name, properties };
        state.validate()?;
        Ok(state)
    }

    fn validate(&self) -> Result<(), String> {
        let valid_char =
            |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit() || b"_.-".contains(&c);
        let property_path = |name: &str| {
            !name.is_empty()
                && name
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
        };
        let valid_id = self.name.split_once(':').is_some_and(|(namespace, path)| {
            !namespace.is_empty()
                && !path.is_empty()
                && namespace.bytes().all(valid_char)
                && path.bytes().all(|c| valid_char(c) || c == b'/')
        });
        if !valid_id || self.name.len() > 256 {
            return Err(format!("无效的方块 ID：{}", self.name));
        }
        if self.properties.len() > 32 {
            return Err("方块状态最多包含 32 个属性。".into());
        }
        for (key, value) in &self.properties {
            let valid_key = key.split_once(':').map_or_else(
                || property_path(key),
                |(namespace, path)| {
                    !namespace.is_empty()
                        && namespace.bytes().all(valid_char)
                        && !path.is_empty()
                        && path.bytes().all(valid_char)
                },
            );
            if !valid_key
                || key.len() > 64
                || value.is_empty()
                || value.len() > 64
                || !value.bytes().all(valid_char)
            {
                return Err(format!("无效的方块状态属性：{key}"));
            }
        }
        Ok(())
    }

    fn is_air(&self) -> bool {
        matches!(
            self.name.as_str(),
            "minecraft:air" | "minecraft:cave_air" | "minecraft:void_air"
        )
    }

    fn to_nucleation(&self) -> BlockState {
        BlockState::new(self.name.as_str()).with_properties(
            self.properties
                .iter()
                .map(|(key, value)| (key.as_str().into(), value.as_str().into()))
                .collect(),
        )
    }

    fn from_nucleation(state: BlockState) -> Result<Self, String> {
        Self::from_parts(
            state.name.to_string(),
            state
                .properties
                .into_iter()
                .map(|(key, value)| (key.to_string(), value.to_string()))
                .collect(),
        )
    }
}

fn project_name(label: Option<&str>, filename: &str) -> String {
    let label = label
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(filename.trim());
    // The editor's name limit is measured in JavaScript UTF-16 code units.
    let mut units = 0;
    let name: String = label
        .chars()
        .take_while(|character| {
            units += character.len_utf16();
            units <= 120
        })
        .collect();
    let name = name.trim();
    if name.is_empty() {
        DEFAULT_NAME.into()
    } else {
        name.into()
    }
}

fn check_position(pos: [i32; 3]) -> Result<(), String> {
    if pos
        .iter()
        .any(|n| !(-MAX_COORDINATE..=MAX_COORDINATE).contains(n))
    {
        return Err("方块坐标需要三个整数，每项在 ±1000000 以内。".into());
    }
    Ok(())
}

fn java_block(
    pos: [i32; 3],
    state: &SceneBlockState,
    entity: Option<&NbtMap>,
    data_version: i32,
    litematic: bool,
) -> Result<PlacedBlock, String> {
    check_position(pos)?;
    let mut block = PlacedBlock {
        pos,
        state: state.clone(),
        block_entity: entity.and_then(|tag| block_entities::read(state, tag)),
        raw_nbt: None,
    };
    if let Some(entity) = entity {
        let payload = raw_nbt::payload(entity, litematic);
        if java_entity(&block, data_version).ok().flatten().as_ref() != Some(&payload) {
            block.raw_nbt = Some(Box::new(raw_nbt::RawNbt::from_nbt(
                raw_nbt::Edition::Java,
                &payload,
            )));
        }
    }
    Ok(block)
}

fn java_entity(block: &PlacedBlock, data_version: i32) -> Result<Option<NbtMap>, String> {
    if let Some(raw) = block
        .raw_nbt
        .as_ref()
        .filter(|raw| raw.edition == raw_nbt::Edition::Java)
    {
        return raw.to_nbt().map(Some);
    }
    Ok(
        block_entities::write(block, data_version)?.map(|(id, mut tag)| {
            tag.insert("id".into(), NbtValue::String(id.into()));
            tag
        }),
    )
}

fn nbt_list(tag: &NbtValue) -> Option<&[NbtValue]> {
    match tag {
        NbtValue::List(items) => Some(items),
        _ => None,
    }
}

fn nbt_position(tag: &NbtValue) -> Option<[i32; 3]> {
    let [x, y, z] = nbt_list(tag)? else {
        return None;
    };
    Some([x.as_i32()?, y.as_i32()?, z.as_i32()?])
}

fn nbt_compound<const N: usize>(entries: [(&str, NbtValue); N]) -> NbtMap {
    let mut tag = NbtMap::new();
    for (key, value) in entries {
        tag.insert(key.into(), value);
    }
    tag
}

fn nbt_vector(pos: [i32; 3]) -> NbtValue {
    NbtValue::List(pos.into_iter().map(NbtValue::Int).collect())
}

fn builder_metadata(blocks: &[&PlacedBlock]) -> NbtMap {
    let namespaces: BTreeSet<_> = blocks
        .iter()
        .filter_map(|block| {
            block
                .state
                .name
                .split_once(':')
                .map(|(namespace, _)| namespace)
        })
        .collect();
    let namespaces = namespaces
        .into_iter()
        .map(|namespace| NbtValue::String(namespace.into()))
        .collect();
    nbt_compound([
        (
            "SoftwareVersion",
            NbtValue::String(env!("CARGO_PKG_VERSION").into()),
        ),
        ("BlockNamespaces", NbtValue::List(namespaces)),
    ])
}

fn read_state(tag: &NbtValue) -> Result<SceneBlockState, String> {
    let invalid = "方块调色板包含无效的状态。";
    let state = tag.as_compound().ok_or(invalid)?;
    let (name, properties) = if let Some(name) = state.get("Name").and_then(NbtValue::as_string) {
        (name, state.get("Properties"))
    } else {
        let name = state
            .get("id")
            .and_then(NbtValue::as_string)
            .ok_or(invalid)?;
        (name, state.get("properties"))
    };
    let mut result = BTreeMap::new();
    if let Some(properties) = properties {
        for (key, value) in properties.as_compound().ok_or(invalid)?.iter() {
            result.insert(key.clone(), value.as_string().ok_or(invalid)?.clone());
        }
    }
    SceneBlockState::from_parts(name.clone(), result)
}

fn write_state(state: &SceneBlockState, data_version: i32) -> NbtValue {
    let (name_key, properties_key) = block_state_keys(data_version);
    let mut tag = nbt_compound([(name_key, NbtValue::String(state.name.clone()))]);
    if !state.properties.is_empty() {
        let mut properties = NbtMap::new();
        for (key, value) in &state.properties {
            properties.insert(key.clone(), NbtValue::String(value.clone()));
        }
        tag.insert(properties_key.into(), NbtValue::Compound(properties));
    }
    NbtValue::Compound(tag)
}

fn read_java_nbt(bytes: &[u8]) -> Result<NbtMap, String> {
    let mut raw = Vec::new();
    let bytes = if bytes.starts_with(&[0x1f, 0x8b]) {
        let mut decoder = GzDecoder::new(bytes);
        (&mut decoder)
            .take(MAX_STRUCTURE_BYTES as u64 + 1)
            .read_to_end(&mut raw)
            .map_err(|error| format!("结构文件的 GZIP 数据损坏。{error}"))?;
        if raw.len() > MAX_STRUCTURE_BYTES {
            return Err("结构文件解压后超过 128 MiB。".into());
        }
        if !decoder.get_ref().is_empty() {
            return Err("GZIP 数据后包含多余的内容。".into());
        }
        raw.as_slice()
    } else {
        bytes
    };
    let mut reader = Cursor::new(bytes);
    let root = read_nbt_with_limits(&mut reader, Endian::Big, NBT_LIMITS)
        .map_err(|error| format!("无法读取 Java NBT。{error}"))?;
    if reader.position() != bytes.len() as u64 {
        return Err("NBT 根标签后包含多余的数据。".into());
    }
    match root {
        NbtValue::Compound(root) => Ok(root),
        _ => Err("文件不是 Java 版 NBT 结构。".into()),
    }
}

fn decode_java(data: &[u8], include_air: bool) -> Result<JavaTemplate, String> {
    let root = read_java_nbt(data)?;
    decode_java_blocks(&root, include_air)
}

fn decode_java_blocks(root: &NbtMap, include_air: bool) -> Result<JavaTemplate, String> {
    let data_version = root
        .get("DataVersion")
        .map(|tag| {
            tag.as_i32()
                .ok_or_else(|| "结构文件中的 DataVersion 无效。".to_owned())
        })
        .transpose()?
        .filter(|&version| version > 0)
        .unwrap_or(DEFAULT_DATA_VERSION);
    let invalid = "文件不是有效的 Minecraft Java 版原版结构。";
    let size = root.get("size").and_then(nbt_position).ok_or(invalid)?;
    if size.iter().any(|&dimension| dimension < 0) {
        return Err(invalid.into());
    }
    let entries = root.get("blocks").and_then(nbt_list).ok_or(invalid)?;
    let palette = root
        .get("palette")
        .or_else(|| root.get("palettes").and_then(nbt_list)?.first())
        .and_then(nbt_list)
        .ok_or("结构文件缺少有效的方块调色板。")?;
    let palette = palette
        .iter()
        .map(read_state)
        .collect::<Result<Vec<_>, _>>()?;
    let mut blocks = Vec::new();
    let mut indices = HashMap::new();
    for entry in entries {
        let entry = entry.as_compound().ok_or(invalid)?;
        let pos = entry
            .get("pos")
            .and_then(nbt_position)
            .filter(|pos| {
                pos.iter()
                    .zip(size)
                    .all(|(&n, dimension)| (0..dimension).contains(&n))
            })
            .ok_or("结构中有方块的坐标超出文件声明的尺寸。")?;
        let state = entry
            .get("state")
            .and_then(NbtValue::as_i32)
            .and_then(|index| usize::try_from(index).ok())
            .and_then(|index| palette.get(index))
            .ok_or("结构引用了无效的方块索引。")?;
        if !include_air && state.is_air() {
            continue;
        }
        let block = java_block(
            pos,
            state,
            entry.get("nbt").and_then(NbtValue::as_compound),
            data_version,
            false,
        )?;
        let index = *indices.entry(pos).or_insert(blocks.len());
        if index == blocks.len() {
            blocks.push(block);
        } else {
            blocks[index] = block;
        }
    }
    Ok(JavaTemplate {
        size,
        data_version,
        blocks,
    })
}

pub fn decode_java_template(data: &[u8]) -> Result<JavaTemplate, String> {
    let template = decode_java(data, true)?;
    if template
        .size
        .iter()
        .any(|&dimension| dimension > MAX_COORDINATE)
    {
        return Err("模板尺寸超过坐标范围。".into());
    }
    Ok(template)
}

type LitematicMetadata = (Option<String>, Option<i32>, Option<EditBounds>);

fn decode_litematic(
    data: &[u8],
    blocks: &mut HashMap<[i32; 3], PlacedBlock>,
) -> Result<LitematicMetadata, String> {
    let limits = structure_limits(MAX_LITEMATIC_VOLUME, NBT_LIMITS);
    // The crate accepts gzip for this format. Also accept raw NBT from older workflows.
    let compressed;
    let data = if data.first() == Some(&10) {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(data).map_err(|error| error.to_string())?;
        compressed = encoder.finish().map_err(|error| error.to_string())?;
        compressed.as_slice()
    } else {
        data
    };
    let schematic = from_litematic_bounded(data, &limits)
        .map_err(|error| format!("无法读取 Litematica 文件（GZIP / NBT）。{error}"))?;
    // NBT compounds are unordered. Resolve overlaps consistently by region name.
    let mut regions: Vec<_> = schematic.get_all_regions().into_iter().collect();
    regions.sort_unstable_by(|(left, _), (right, _)| left.cmp(right));
    let mut bounds: Option<EditBounds> = None;
    for (_, region) in regions {
        if let Some(region_bounds) =
            EditBounds::from_size(region.position.into(), region.size.into())?
        {
            bounds = Some(bounds.map_or(region_bounds, |previous| previous.union(region_bounds)));
        }
        add_region_blocks(region, [0; 3], blocks, schematic.metadata.mc_version)?;
    }
    Ok((
        schematic.metadata.name,
        schematic.metadata.mc_version,
        bounds,
    ))
}

fn structure_limits(max_volume: usize, nbt: NbtReadLimits) -> DecodeLimits {
    DecodeLimits {
        max_input_bytes: MAX_STRUCTURE_BYTES,
        max_decompressed_bytes: MAX_STRUCTURE_BYTES,
        max_dimension: max_volume,
        max_volume,
        max_nbt_depth: nbt.max_depth,
        max_nbt_string_bytes: nbt.max_string_bytes,
        max_nbt_collection_items: nbt.max_collection_items,
        max_nbt_nodes: nbt.max_nodes,
        ..DecodeLimits::default()
    }
}

fn add_region_blocks(
    region: &Region,
    offset: [i32; 3],
    blocks: &mut HashMap<[i32; 3], PlacedBlock>,
    data_version: Option<i32>,
) -> Result<(), String> {
    let palette = region
        .get_palette()
        .into_iter()
        .map(SceneBlockState::from_nucleation)
        .collect::<Result<Vec<_>, _>>()?;
    // Nucleation's row iterator increments X after visiting the last cell.
    if region
        .get_tight_bounds()
        .is_some_and(|bounds| bounds.max.0 == i32::MAX)
    {
        return Err("方块坐标超出编辑器上限。".into());
    }
    for ((x, y, z), index) in region.content_cells() {
        let pos = [x, y, z];
        let mut placed = [0; 3];
        for axis in 0..3 {
            placed[axis] = pos[axis]
                .checked_add(offset[axis])
                .ok_or("方块坐标超出编辑器上限。")?;
        }
        let entity = region
            .block_entities
            .get(&(x, y, z))
            .map(|entity| entity.nbt.as_ref());
        let state = &palette[index as usize];
        if !state.is_air() {
            let block = java_block(
                placed,
                state,
                entity,
                data_version
                    .filter(|&version| version > 0)
                    .unwrap_or(DEFAULT_DATA_VERSION),
                true,
            )?;
            blocks.insert(placed, block);
        }
    }
    Ok(())
}

fn litematic_edit_bounds(root: &NbtMap) -> Option<EditBounds> {
    let metadata = root.get(BUILDER_METADATA_TAG)?.as_compound()?;
    let bounds = EditBounds {
        min: nbt_position(metadata.get("EditBoundsMin")?)?,
        max: nbt_position(metadata.get("EditBoundsMax")?)?,
    };
    bounds.validate().ok()?;
    Some(bounds)
}

pub fn decode(data: &[u8], format: StructureFormat, filename: &str) -> Result<Structure, String> {
    if data.len() > MAX_STRUCTURE_BYTES {
        return Err("结构文件超过 128 MiB。".into());
    }
    let mut regions = HashMap::new();
    let mut bedrock_entities = None;
    let mut java_entities = Vec::new();
    let (label, data_version, mut blocks, edit_bounds) = match format {
        StructureFormat::Nbt => {
            let root = read_java_nbt(data)?;
            java_entities = java_entities::read_template(&root)?;
            let template = decode_java_blocks(&root, false)?;
            let bounds = EditBounds::from_size([0; 3], template.size)?;
            (None, Some(template.data_version), template.blocks, bounds)
        }
        StructureFormat::Litematic => {
            let root = read_java_nbt(data)?;
            java_entities = java_entities::read_litematic(&root)?;
            let (label, version, declared) = decode_litematic(data, &mut regions)?;
            let bounds = litematic_edit_bounds(&root)
                .filter(|bounds| regions.keys().all(|&pos| bounds.contains(pos)))
                .or(declared);
            (label, version, regions.into_values().collect(), bounds)
        }
        StructureFormat::Mcstructure => {
            let (label, version, entities, bounds) = bedrock::decode(data, &mut regions)?;
            bedrock_entities = entities;
            (label, version, regions.into_values().collect(), bounds)
        }
    };
    blocks.sort_unstable_by_key(|block| [block.pos[1], block.pos[2], block.pos[0]]);
    Ok(Structure {
        version: 1,
        name: project_name(label.as_deref(), filename),
        data_version: data_version
            .filter(|&version| version > 0)
            .unwrap_or(DEFAULT_DATA_VERSION),
        blocks,
        edit_bounds,
        bedrock_entities,
        java_entities,
    })
}

fn encode_java(
    data_version: i32,
    blocks: &[&PlacedBlock],
    offset: [i32; 3],
    size: [i32; 3],
    entities: &[java_entities::WorldEntity],
) -> Result<Vec<u8>, String> {
    // Each block contributes a compound, its state index, a position list and three coordinates.
    if blocks.len() > NBT_LIMITS.max_nodes / 6 {
        return Err("方块数超过 Java NBT 读写上限，请分区保存。".into());
    }
    let mut indices = HashMap::new();
    let mut palette = Vec::new();
    let mut entries = Vec::with_capacity(blocks.len());
    for block in blocks {
        let index = *indices.entry(&block.state).or_insert_with(|| {
            let index = palette.len() as i32;
            palette.push(write_state(&block.state, data_version));
            index
        });
        let pos = std::array::from_fn(|axis| block.pos[axis] - offset[axis]);
        let mut entry = nbt_compound([("pos", nbt_vector(pos)), ("state", NbtValue::Int(index))]);
        if let Some(tag) = java_entity(block, data_version)? {
            entry.insert("nbt".into(), NbtValue::Compound(tag));
        }
        entries.push(NbtValue::Compound(entry));
    }
    let root = nbt_compound([
        ("DataVersion", NbtValue::Int(data_version)),
        (
            BUILDER_METADATA_TAG,
            NbtValue::Compound(builder_metadata(blocks)),
        ),
        ("size", nbt_vector(size)),
        ("palette", NbtValue::List(palette)),
        ("blocks", NbtValue::List(entries)),
        (
            "entities",
            NbtValue::List(
                entities
                    .iter()
                    .map(|entity| entity.to_template(offset))
                    .collect::<Result<_, _>>()?,
            ),
        ),
    ]);
    validate_java_nbt_compound(&root, 0, &mut 1)?;
    let mut writer = BufWriter::new(BoundedNbtWriter {
        output: GzEncoder::new(Vec::new(), Compression::fast()),
        bytes: 0,
    });
    write_nbt(
        &mut writer,
        Some(""),
        &root.into_quartz_nbt(),
        Flavor::Uncompressed,
    )
    .map_err(|error| error.to_string())?;
    let encoder = writer.into_inner().map_err(|error| error.to_string())?;
    encoder.output.finish().map_err(|error| error.to_string())
}

fn validate_java_nbt_compound(
    entries: &NbtMap,
    depth: usize,
    nodes: &mut usize,
) -> Result<(), String> {
    for (key, value) in entries.iter() {
        validate_java_nbt_string(key)?;
        validate_java_nbt(value, depth + 1, nodes)?;
    }
    Ok(())
}

fn validate_java_nbt_string(value: &str) -> Result<(), String> {
    let bytes: usize = value
        .encode_utf16()
        .map(|unit| match unit {
            1..=0x7f => 1,
            0..=0x7ff => 2,
            _ => 3,
        })
        .sum();
    if bytes > NBT_LIMITS.max_string_bytes {
        return Err("结构超过 Java NBT 字符串长度上限。".into());
    }
    Ok(())
}

fn validate_java_nbt(tag: &NbtValue, depth: usize, nodes: &mut usize) -> Result<(), String> {
    *nodes += 1;
    if depth > NBT_LIMITS.max_depth || *nodes > NBT_LIMITS.max_nodes {
        return Err("结构超过 Java NBT 标签数量或嵌套深度上限，请分区保存。".into());
    }
    let collection = |length| {
        if length > NBT_LIMITS.max_collection_items {
            Err("结构超过 Java NBT 集合长度上限。".into())
        } else {
            Ok(())
        }
    };
    match tag {
        NbtValue::Compound(entries) => validate_java_nbt_compound(entries, depth, nodes),
        NbtValue::List(entries) => {
            collection(entries.len())?;
            for entry in entries {
                validate_java_nbt(entry, depth + 1, nodes)?;
            }
            Ok(())
        }
        NbtValue::String(value) => validate_java_nbt_string(value),
        NbtValue::ByteArray(values) => collection(values.len()),
        NbtValue::IntArray(values) => collection(values.len()),
        NbtValue::LongArray(values) => collection(values.len()),
        _ => Ok(()),
    }
}

struct BoundedNbtWriter<W> {
    output: W,
    bytes: usize,
}

impl<W: Write> Write for BoundedNbtWriter<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > MAX_STRUCTURE_BYTES - self.bytes {
            return Err(io::Error::other("结构解压后超过 128 MiB，请分区保存。"));
        }
        let written = self.output.write(data)?;
        self.bytes += written;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}

fn add_litematic_metadata(bytes: &[u8], metadata: &NbtMap) -> io::Result<Vec<u8>> {
    let mut input = GzDecoder::new(bytes);
    let mut header = [0; 3];
    input.read_exact(&mut header)?;
    let [tag, name_high, name_low] = header;
    if tag != 10 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Expected an NBT root compound",
        ));
    }
    let name_len = u16::from_be_bytes([name_high, name_low]);
    let mut root_name = vec![0; usize::from(name_len)];
    input.read_exact(&mut root_name)?;

    // Nucleation has no general Litematica metadata hook. A named NBT root
    // compound has the same encoding as a compound field in the root payload.
    let mut writer = BufWriter::new(BoundedNbtWriter {
        output: GzEncoder::new(Vec::new(), Compression::new(3)),
        bytes: 0,
    });
    writer.write_all(&header)?;
    writer.write_all(&root_name)?;
    write_nbt(
        &mut writer,
        Some(BUILDER_METADATA_TAG),
        &metadata.to_quartz_nbt(),
        Flavor::Uncompressed,
    )
    .map_err(io::Error::other)?;
    io::copy(&mut input, &mut writer)?;
    writer
        .into_inner()
        .map_err(|error| error.into_error())?
        .output
        .finish()
}

fn encode_litematic(
    project: &Structure,
    blocks: &[&PlacedBlock],
    offset: [i32; 3],
    origin: [i32; 3],
    size: [i32; 3],
    edit_bounds: Option<EditBounds>,
) -> Result<Vec<u8>, String> {
    if size.into_iter().map(i64::from).product::<i64>() > MAX_LITEMATIC_VOLUME as i64 {
        return Err("投影的包围盒超过 1600 万格。".into());
    }
    let mut region = build_region(blocks, offset, origin, size)?;
    let mut entity_nodes = 0;
    for entity in &project.java_entities {
        region.add_entity(entity.to_litematic(offset, origin, &mut entity_nodes)?);
    }
    for block in blocks {
        if let Some(tag) = java_entity(block, project.data_version)? {
            validate_java_nbt_compound(&tag, 4, &mut entity_nodes)?;
            let id = tag
                .get("id")
                .and_then(NbtValue::as_string)
                .map(String::as_str)
                .unwrap_or(&block.state.name);
            let [x, y, z] =
                std::array::from_fn(|axis| origin[axis] + block.pos[axis] - offset[axis]);
            let mut entity = BlockEntity::new(id.into(), (x, y, z));
            entity.set_nbt(tag);
            region.add_block_entity(entity);
        }
    }
    let mut schematic = UniversalSchematic::new(project.name.clone());
    schematic.metadata.author = Some("Builder MCP".into());
    schematic.metadata.mc_version = Some(project.data_version);
    schematic.add_region(region);
    let bytes = to_litematic_with_compression(&schematic, Compression::fast())
        .map_err(|error| error.to_string())?;
    let mut metadata = builder_metadata(blocks);
    // Nucleation compacts empty borders when writing a Litematica region.
    if let Some(bounds) = edit_bounds {
        metadata.insert("EditBoundsMin".into(), nbt_vector(bounds.min));
        metadata.insert("EditBoundsMax".into(), nbt_vector(bounds.max));
    }
    add_litematic_metadata(&bytes, &metadata).map_err(|error| error.to_string())
}

fn build_region(
    blocks: &[&PlacedBlock],
    offset: [i32; 3],
    origin: [i32; 3],
    size: [i32; 3],
) -> Result<Region, String> {
    let [x, y, z] = origin;
    let [width, height, depth] = size;
    let mut region = Region::try_new("Main".into(), (x, y, z), (width, height, depth))?;
    let mut states = HashMap::new();
    for block in blocks {
        let state = states
            .entry(&block.state)
            .or_insert_with(|| block.state.to_nucleation());
        let [x, y, z] = std::array::from_fn(|axis| origin[axis] + block.pos[axis] - offset[axis]);
        region.set_block(x, y, z, state);
    }
    Ok(region)
}

pub fn encode(
    project: &Structure,
    format: StructureFormat,
    preserve_origin: bool,
) -> Result<Vec<u8>, String> {
    if project.version != 1 {
        return Err("项目格式不受支持。".into());
    }
    if project.name.trim().is_empty() || project.name.encode_utf16().count() > 120 {
        return Err("项目名称需要 1 至 120 个字符。".into());
    }
    if project.data_version <= 0 {
        return Err("DataVersion 必须是正整数。".into());
    }
    if format != StructureFormat::Mcstructure && project.bedrock_entities.is_some() {
        return Err("该结构包含基岩版实体，请使用 .mcstructure 保存。".into());
    }
    if format == StructureFormat::Mcstructure && !project.java_entities.is_empty() {
        return Err("该结构包含 Java 版实体，请使用 .nbt 或 .litematic 保存。".into());
    }

    let mut blocks = Vec::with_capacity(project.blocks.len());
    let mut edit_bounds = project.edit_bounds.filter(|_| preserve_origin);
    if let Some(bounds) = edit_bounds {
        bounds.validate()?;
    }
    let edition = if format == StructureFormat::Mcstructure {
        raw_nbt::Edition::Bedrock
    } else {
        raw_nbt::Edition::Java
    };
    for block in &project.blocks {
        check_position(block.pos)?;
        block.state.validate()?;
        if !block.state.is_air() {
            if edit_bounds.is_some_and(|bounds| !bounds.contains(block.pos)) {
                edit_bounds = None;
            }
            if edition == raw_nbt::Edition::Bedrock && block.block_entity.is_some() {
                return Err(
                    "该结构包含 Java 版方块实体数据，请使用 .nbt 或 .litematic 保存。".into(),
                );
            }
            if block
                .raw_nbt
                .as_ref()
                .is_some_and(|raw| raw.edition != edition)
            {
                return Err(
                    "该结构包含另一版 Minecraft 的 Raw NBT，请选择与数据相同版别的格式。".into(),
                );
            }
            blocks.push(block);
        }
    }
    blocks.sort_unstable_by_key(|block| [block.pos[1], block.pos[2], block.pos[0]]);
    let positions = blocks.iter().map(|block| block.pos).chain(
        project
            .java_entities
            .iter()
            .flat_map(|entity| entity.bounds_positions()),
    );
    let mut positions = positions.peekable();
    let first = positions.peek().copied().unwrap_or_else(|| {
        project
            .bedrock_entities
            .as_ref()
            .map_or([0; 3], |entities| entities.editor_origin)
    });
    let (mut min, mut max) = (first, first);
    for pos in positions {
        check_position(pos)?;
        for axis in 0..3 {
            min[axis] = min[axis].min(pos[axis]);
            max[axis] = max[axis].max(pos[axis]);
        }
    }
    check_position(min)?;
    if let Some(bounds) = edit_bounds {
        if format == StructureFormat::Litematic {
            if blocks.is_empty() && project.java_entities.is_empty() {
                min = bounds.min;
                max = bounds.min;
            }
        } else {
            min = bounds.min;
            max = bounds.max;
        }
    }
    let output_min = match (preserve_origin, format) {
        (false, _) => [0; 3],
        (true, StructureFormat::Nbt) => min.map(|n| n.max(0)),
        (true, _) => min,
    };
    let output_max = std::array::from_fn(|axis| output_min[axis] + max[axis] - min[axis]);
    check_position(output_max)
        .map_err(|_| "保存后的方块坐标超出编辑器上限，请缩小结构范围。".to_owned())?;
    let bytes = match format {
        StructureFormat::Nbt => {
            let offset = if preserve_origin {
                min.map(|n| n.min(0))
            } else {
                min
            };
            let size = std::array::from_fn(|axis| max[axis] - offset[axis] + 1);
            encode_java(
                project.data_version,
                &blocks,
                offset,
                size,
                &project.java_entities,
            )
        }
        StructureFormat::Litematic => {
            let origin = if preserve_origin { min } else { [0; 3] };
            let size = std::array::from_fn(|axis| max[axis] - min[axis] + 1);
            encode_litematic(project, &blocks, min, origin, size, edit_bounds)
        }
        StructureFormat::Mcstructure => {
            let origin = if preserve_origin { min } else { [0; 3] };
            let size = std::array::from_fn(|axis| max[axis] - min[axis] + 1);
            bedrock::encode(project, &blocks, min, origin, size)
        }
    }?;
    if bytes.len() > MAX_STRUCTURE_BYTES {
        return Err("结构文件超过 128 MiB，请分区保存。".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn decode(data: &[u8], format: StructureFormat, filename: &str) -> Result<Structure, String> {
        let mut project = super::decode(data, format, filename)?;
        project.edit_bounds = None;
        Ok(project)
    }

    fn project() -> Structure {
        serde_json::from_value(json!({
            "version": 1,
            "name": "测试 🧱",
            "dataVersion": 3955,
            "blocks": [
                {"pos": [-5, 4, 3], "state": {"name": "test:stairs", "properties": {"facing": "east"}}},
                {"pos": [-2, 5, 8], "state": {"name": "test:floor"}}
            ]
        })).unwrap()
    }

    #[test]
    fn edit_bounds_survive_saving_sparse_and_empty_structures() {
        for (format, min) in [
            (StructureFormat::Nbt, [0; 3]),
            (StructureFormat::Litematic, [-13, 3, 9]),
            (StructureFormat::Mcstructure, [-13, 3, 9]),
        ] {
            let bounds = EditBounds::from_size(min, [8, 4, 6]).unwrap().unwrap();
            let mut fixture: Structure = serde_json::from_value(json!({
                "version": 1, "name": "Sparse", "dataVersion": 3955,
                "blocks": [{"pos": [min[0] + 1, min[1] + 1, min[2] + 1],
                    "state": {"name": "minecraft:stone"}}]
            }))
            .unwrap();
            fixture.edit_bounds = Some(bounds);
            for count in [1, 0] {
                fixture.blocks.truncate(count);
                let data = encode(&fixture, format, true).unwrap();
                let decoded = super::decode(&data, format, &fixture.name).unwrap();
                assert_eq!(decoded.edit_bounds, Some(bounds));
                assert_eq!(decoded.blocks, fixture.blocks);
            }
        }
    }

    #[test]
    fn java_structures_keep_states_and_support_raw_nbt() {
        let mut expected = project();
        let bytes = encode(&expected, StructureFormat::Nbt, true).unwrap();
        expected.blocks[0].pos = [0, 4, 3];
        expected.blocks[1].pos = [3, 5, 8];
        let mut raw = Vec::new();
        GzDecoder::new(bytes.as_slice())
            .read_to_end(&mut raw)
            .unwrap();
        for data in [bytes, raw] {
            assert_eq!(
                decode(&data, StructureFormat::Nbt, &expected.name).unwrap(),
                expected
            );
        }
    }

    #[test]
    fn java_world_entities_survive_same_edition_saves_and_exports() {
        let fixture: Structure = serde_json::from_value(json!({
            "version": 1, "name": "Entity fixture", "dataVersion": 3955,
            "blocks": [{"pos": [10, 20, 30], "state": {"name": "minecraft:stone"}}],
            "javaEntities": [{ "pos": [11.5, 20.25, 30.5], "blockPos": [11, 20, 30], "nbt": {
                "edition": "java", "tags": {
                    "id": {"type": "string", "value": "fixture:display"},
                    "Custom": {"type": "long", "value": "9223372036854775807"},
                    "Rotation": {"type": "list", "value": [{"type": "float", "value": 90}, {"type": "float", "value": 0}]}
                }
            }}]
        })).unwrap();
        for format in [StructureFormat::Nbt, StructureFormat::Litematic] {
            for preserve in [true, false] {
                let bytes = encode(&fixture, format, preserve).unwrap();
                let loaded = decode(&bytes, format, "Fixture").unwrap();
                let entity = serde_json::to_value(&loaded.java_entities[0]).unwrap();
                assert_eq!(
                    entity["pos"],
                    if preserve {
                        json!([11.5, 20.25, 30.5])
                    } else {
                        json!([1.5, 0.25, 0.5])
                    }
                );
                assert_eq!(entity["nbt"]["tags"]["id"]["value"], "fixture:display");
                assert_eq!(
                    entity["nbt"]["tags"]["Custom"]["value"],
                    "9223372036854775807"
                );
                assert_eq!(
                    entity["nbt"]["tags"]["Rotation"]["value"][0]["type"],
                    "float"
                );
            }
        }
        assert!(
            encode(&fixture, StructureFormat::Mcstructure, true)
                .unwrap_err()
                .contains("Java 版实体")
        );
    }

    #[test]
    fn cross_edition_save_rejects_structured_java_block_entities() {
        let fixture: Structure = serde_json::from_value(json!({
            "version": 1, "name": "Chest", "dataVersion": 3955,
            "blocks": [{"pos": [0, 0, 0], "state": {"name": "minecraft:chest"},
                "blockEntity": {"lootTable": "fixture:loot"}}]
        }))
        .unwrap();
        assert!(
            encode(&fixture, StructureFormat::Mcstructure, true)
                .unwrap_err()
                .contains("Java 版方块实体")
        );
    }

    #[test]
    fn java_export_checks_modified_utf8_and_decompressed_limits_before_writing() {
        assert!(validate_java_nbt_string(&"🧱".repeat(11_000)).is_err());
        assert!(validate_java_nbt_string(&"🧱".repeat(10_000)).is_ok());
        let mut writer = BoundedNbtWriter {
            output: Vec::new(),
            bytes: MAX_STRUCTURE_BYTES - 1,
        };
        assert!(writer.write_all(&[1, 2]).is_err());
        assert!(writer.output.is_empty());
    }

    #[test]
    fn saving_rejects_rebased_blocks_outside_the_readable_coordinate_range() {
        let mut fixture = project();
        fixture.blocks[0].pos = [-1_000_000, 0, 0];
        fixture.blocks[1].pos = [1, 0, 0];
        for format in [
            StructureFormat::Nbt,
            StructureFormat::Litematic,
            StructureFormat::Mcstructure,
        ] {
            assert!(
                encode(&fixture, format, false)
                    .unwrap_err()
                    .contains("坐标")
            );
        }
        assert!(
            encode(&fixture, StructureFormat::Nbt, true)
                .unwrap_err()
                .contains("坐标")
        );
        let data = encode(&fixture, StructureFormat::Litematic, true).unwrap();
        assert_eq!(
            decode(&data, StructureFormat::Litematic, "Fixture").unwrap(),
            fixture
        );
    }

    #[test]
    fn litematic_rejects_an_entity_that_would_expand_the_compacted_region() {
        let fixture: Structure = serde_json::from_value(json!({
            "version": 1, "name": "Entity bounds", "dataVersion": 3955,
            "blocks": [],
            "javaEntities": [{ "pos": [0.5, 0.5, 0.5], "blockPos": [5000, 5000, 0], "nbt": {
                "edition": "java", "tags": {
                    "id": {"type": "string", "value": "minecraft:armor_stand"}
                }
            }}]
        }))
        .unwrap();
        assert!(
            encode(&fixture, StructureFormat::Litematic, true)
                .unwrap_err()
                .contains("包围盒")
        );
    }

    #[test]
    fn java_exports_encode_sign_components_with_modified_utf8() {
        let text = "欢迎 🧱\0";
        let fixture: Structure = serde_json::from_value(json!({
            "version": 1, "name": "Sign", "dataVersion": 5023,
            "blocks": [{"pos": [0, 0, 0], "state": {"name": "minecraft:oak_sign"}, "rawNbt": {
                "edition": "java", "tags": {
                    "id": {"type": "string", "value": "minecraft:sign"},
                    "front_text": {"type": "compound", "value": {
                        "messages": {"type":"list", "value":[{"type":"string", "value":text}]}
                    }}
                }
            }}]
        }))
        .unwrap();
        for format in [StructureFormat::Nbt, StructureFormat::Litematic] {
            let data = encode(&fixture, format, true).unwrap();
            let mut raw = Vec::new();
            GzDecoder::new(data.as_slice())
                .read_to_end(&mut raw)
                .unwrap();
            assert!(
                raw.windows(8)
                    .any(|bytes| bytes == [0xed, 0xa0, 0xbe, 0xed, 0xb7, 0xb1, 0xc0, 0x80])
            );
            assert_eq!(decode(&data, format, "Sign").unwrap(), fixture);
        }
    }

    #[test]
    fn jigsaw_template_command_retains_dimensions_explicit_air_and_file_order() {
        let fixture: Structure = serde_json::from_value(json!({
            "version": 1, "name": "Template", "dataVersion": 5023,
            "blocks": [
                {"pos": [2, 1, 1], "state": {"name": "minecraft:jigsaw", "properties": {"orientation": "east_up"}},
                    "blockEntity": {
                        "name": "test:entry", "target": "test:exit", "pool": "test:room", "final_state": "minecraft:stone",
                        "joint": "aligned", "selection_priority": 0, "placement_priority": 0
                    }},
                {"pos": [0, 0, 0], "state": {"name": "minecraft:air"}}
            ]
        })).unwrap();
        let size = [8, 3, 5];
        let data = encode_java(
            fixture.data_version,
            &fixture.blocks.iter().collect::<Vec<_>>(),
            [0; 3],
            size,
            &[],
        )
        .unwrap();
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("template.nbt");
        std::fs::write(&path, &data).unwrap();
        let template =
            tauri::async_runtime::block_on(crate::jigsaw_files::read_jigsaw_template(path))
                .unwrap();
        assert_eq!(template.size, size);
        assert_eq!(template.data_version, fixture.data_version);
        assert_eq!(template.blocks, fixture.blocks);
        assert_eq!(
            decode(&data, StructureFormat::Nbt, "Template")
                .unwrap()
                .blocks,
            fixture.blocks[..1]
        );
    }

    #[test]
    fn litematic_save_keeps_origin_and_export_rebases() {
        let format = StructureFormat::Litematic;
        let mut expected = project();
        let saved = encode(&expected, format, true).unwrap();
        assert_eq!(decode(&saved, format, "fallback").unwrap(), expected);

        let exported = encode(&expected, format, false).unwrap();
        expected.blocks[0].pos = [0, 0, 0];
        expected.blocks[1].pos = [3, 1, 5];
        assert_eq!(decode(&exported, format, "fallback").unwrap(), expected);
    }

    #[test]
    fn litematic_packs_sparse_palette_indices_across_word_boundaries() {
        let mut fixture = project();
        fixture.blocks.clear();
        for y in 0..2 {
            for z in 0..5 {
                for x in 0..9 {
                    if x == 2 && z == 2 {
                        continue;
                    }
                    let level = ((y * 5 + z) * 9 + x) % 5;
                    fixture.blocks.push(PlacedBlock {
                        pos: [x, y, z],
                        state: SceneBlockState::from_parts(
                            "test:panel".into(),
                            BTreeMap::from([("level".into(), level.to_string())]),
                        )
                        .unwrap(),
                        block_entity: None,
                        raw_nbt: None,
                    });
                }
            }
        }
        let format = StructureFormat::Litematic;
        let data = encode(&fixture, format, true).unwrap();
        assert_eq!(decode(&data, format, "fallback").unwrap(), fixture);
    }

    #[test]
    fn typed_raw_block_entities_round_trip_in_their_edition() {
        for (edition, id, formats) in [
            (
                "java",
                "example:device",
                &[StructureFormat::Nbt, StructureFormat::Litematic][..],
            ),
            (
                "bedrock",
                "ExampleDevice",
                &[StructureFormat::Mcstructure][..],
            ),
        ] {
            let expected: Structure = serde_json::from_value(json!({
                "version": 1, "name": "Typed", "dataVersion": 3955,
                "blocks": [
                    {"pos": [1, 2, 3], "state": {"name": "minecraft:stone"}},
                    {"pos": [4, 5, 6], "state": {"name": "example:device"}, "rawNbt": {
                        "edition": edition, "tags": {
                            "id": {"type": "string", "value": id},
                            "Enabled": {"type": "byte", "value": 1},
                            "Data": {"type": "list", "value": [{"type": "compound", "value": {
                                "w": {"type": "long", "value": "9223372036854775807"},
                                "s": {"type": "short", "value": -300},
                                "f": {"type": "float", "value": "-0"},
                                "d": {"type": "double", "value": "NaN"},
                                "array": {"type": "long_array", "value": ["-9223372036854775808", "0"]}
                            }}]}
                        }
                    }}
                ]
            })).unwrap();
            for &format in formats {
                let data = encode(&expected, format, true).unwrap();
                assert_eq!(decode(&data, format, "Typed").unwrap(), expected);
            }
            let other = if edition == "java" {
                StructureFormat::Mcstructure
            } else {
                StructureFormat::Nbt
            };
            assert!(
                encode(&expected, other, true)
                    .unwrap_err()
                    .contains("Raw NBT")
            );
        }
    }

    #[test]
    fn java_formats_preserve_banner_patterns_and_jigsaw_at_their_block_positions() {
        let mut expected: Structure = serde_json::from_value(json!({
            "version": 1, "name": "Fixture", "dataVersion": 3955,
            "blocks": [
                {"pos": [2, 1, 4], "state": {"name": "minecraft:red_banner"}, "blockEntity": {
                    "patterns": [{"pattern": "minecraft:stripe_top", "color": "white"}]
                }},
                {"pos": [3, 1, 4], "state": {"name": "minecraft:red_banner"}, "blockEntity": {
                    "patterns": [{"pattern": "minecraft:rhombus", "color": "blue"}]
                }},
                {"pos": [4, 1, 4], "state": {"name": "minecraft:jigsaw", "properties": {"orientation": "east_up"}},
                    "blockEntity": {
                        "name": "fixture:entry", "target": "fixture:exit", "pool": "fixture:rooms",
                        "final_state": "minecraft:oak_log[axis=x]", "joint": "aligned",
                        "selection_priority": 2, "placement_priority": -1
                    }
                }
            ]
        })).unwrap();
        for version in [3465, 3955, 5023] {
            expected.data_version = version;
            for format in [StructureFormat::Nbt, StructureFormat::Litematic] {
                let bytes = encode(&expected, format, true).unwrap();
                assert_eq!(decode(&bytes, format, "Fixture").unwrap(), expected);
            }
        }
    }

    #[test]
    fn java_formats_preserve_chest_loot_tables_and_full_long_seeds() {
        let fixture: Structure = serde_json::from_value(json!({
            "version": 1, "name": "Chests", "dataVersion": 5023,
            "blocks": [
                {"pos": [1, 0, 0], "state": {"name": "minecraft:chest"}, "blockEntity": {
                    "lootTable": "minecraft:chests/simple_dungeon"
                }},
                {"pos": [2, 0, 0], "state": {"name": "minecraft:trapped_chest"}, "blockEntity": {
                    "lootTable": "fixture:chests/entrance", "lootTableSeed": "-9223372036854775808"
                }},
                {"pos": [3, 0, 0], "state": {"name": "minecraft:waxed_oxidized_copper_chest"}, "blockEntity": {
                    "lootTable": "fixture:chests/vault", "lootTableSeed": "9223372036854775807"
                }}
            ]
        }))
        .unwrap();
        for format in [StructureFormat::Nbt, StructureFormat::Litematic] {
            let bytes = encode(&fixture, format, true).unwrap();
            assert_eq!(decode(&bytes, format, &fixture.name).unwrap(), fixture);
        }

        for (block, id, seed) in [
            (&fixture.blocks[0], "minecraft:chest", None),
            (
                &fixture.blocks[1],
                "minecraft:trapped_chest",
                Some(i64::MIN),
            ),
            (&fixture.blocks[2], "minecraft:chest", Some(i64::MAX)),
        ] {
            let (entity_id, tag) = block_entities::write(block, fixture.data_version)
                .unwrap()
                .unwrap();
            assert_eq!(entity_id, id);
            assert_eq!(tag.get("LootTableSeed"), seed.map(NbtValue::Long).as_ref());
        }
        let trapped = &fixture.blocks[1];
        assert_eq!(
            block_entities::write(trapped, 1343).unwrap().unwrap().0,
            "minecraft:chest"
        );
        assert_eq!(
            block_entities::write(trapped, 512).unwrap().unwrap().0,
            "Chest"
        );
    }

    #[test]
    fn structures_store_the_exporter_version_and_used_namespaces() {
        let mut fixture = project();
        fixture.blocks.push(PlacedBlock {
            pos: [-4, 4, 4],
            state: SceneBlockState::from_parts("create:casing".into(), BTreeMap::new()).unwrap(),
            block_entity: None,
            raw_nbt: None,
        });
        for format in [StructureFormat::Nbt, StructureFormat::Litematic] {
            let bytes = encode(&fixture, format, true).unwrap();
            let root = read_java_nbt(&bytes).unwrap();
            let metadata = root
                .get(BUILDER_METADATA_TAG)
                .unwrap()
                .as_compound()
                .unwrap();
            assert_eq!(
                metadata
                    .get("SoftwareVersion")
                    .unwrap()
                    .as_string()
                    .unwrap(),
                env!("CARGO_PKG_VERSION")
            );
            let namespaces = metadata.get("BlockNamespaces").and_then(nbt_list).unwrap();
            assert_eq!(
                namespaces
                    .iter()
                    .map(|tag| tag.as_string().unwrap())
                    .collect::<Vec<_>>(),
                ["create", "test"]
            );
        }
    }

    #[test]
    fn empty_structures_reopen_and_truncated_gzip_is_rejected() {
        let mut expected = project();
        expected.blocks.clear();
        for format in [StructureFormat::Nbt, StructureFormat::Litematic] {
            let data = encode(&expected, format, true).unwrap();
            assert_eq!(decode(&data, format, &expected.name).unwrap(), expected);
            let root = read_java_nbt(&data).unwrap();
            let metadata = root
                .get(BUILDER_METADATA_TAG)
                .unwrap()
                .as_compound()
                .unwrap();
            assert!(
                metadata
                    .get("BlockNamespaces")
                    .and_then(nbt_list)
                    .unwrap()
                    .is_empty()
            );
            assert!(decode(&data[..data.len() - 1], format, &expected.name).is_err());
        }
    }
}

use super::{
    check_position, nbt_list, nbt_position, nbt_vector,
    raw_nbt::{Edition, RawNbt},
};
use nucleation::{
    Entity,
    nbt::{NbtMap, NbtValue},
};
use serde::{Deserialize, Serialize};

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorldEntity {
    pos: [f64; 3],
    block_pos: [i32; 3],
    nbt: RawNbt,
}

fn position(value: Option<&NbtValue>, offset: [i32; 3]) -> Result<[f64; 3], String> {
    let invalid = "Java 结构包含无效的实体位置。";
    let Some([x, y, z]) = value.and_then(nbt_list) else {
        return Err(invalid.into());
    };
    let mut pos = [0.0; 3];
    for (axis, coordinate) in [x, y, z].into_iter().enumerate() {
        pos[axis] = match coordinate {
            NbtValue::Double(value) => *value,
            NbtValue::Float(value) => f64::from(*value),
            _ => return Err(invalid.into()),
        } + f64::from(offset[axis]);
        if !pos[axis].is_finite() || pos[axis].abs() > f64::from(super::MAX_COORDINATE) + 1.0 {
            return Err(invalid.into());
        }
    }
    Ok(pos)
}

fn checked_list(value: Option<&NbtValue>) -> Result<&[NbtValue], String> {
    value.map_or(Ok(&[][..]), |tag| {
        nbt_list(tag).ok_or_else(|| "Java 结构包含无效的实体列表。".into())
    })
}

pub(super) fn read_template(root: &NbtMap) -> Result<Vec<WorldEntity>, String> {
    checked_list(root.get("entities"))?
        .iter()
        .map(|entry| {
            let row = entry.as_compound().ok_or("Java 结构包含无效的实体条目。")?;
            let pos = position(row.get("pos"), [0; 3])?;
            let block_pos = row
                .get("blockPos")
                .and_then(nbt_position)
                .ok_or("Java 结构包含无效的实体方块坐标。")?;
            let nbt = row
                .get("nbt")
                .and_then(NbtValue::as_compound)
                .ok_or("Java 结构缺少实体 NBT。")?;
            check_position(block_pos)?;
            check_position(pos.map(|coordinate| coordinate.floor() as i32))?;
            Ok(WorldEntity {
                pos,
                block_pos,
                nbt: RawNbt::from_nbt(Edition::Java, nbt),
            })
        })
        .collect()
}

pub(super) fn read_litematic(root: &NbtMap) -> Result<Vec<WorldEntity>, String> {
    let regions = root
        .get("Regions")
        .and_then(NbtValue::as_compound)
        .ok_or("Litematica 文件缺少区域。")?;
    let mut entities = Vec::new();
    let mut regions: Vec<_> = regions.iter().collect();
    regions.sort_unstable_by_key(|(name, _)| *name);
    for (_, region) in regions {
        let Some(region) = region.as_compound() else {
            continue;
        };
        let entries = checked_list(region.get("Entities"))?;
        if entries.is_empty() {
            continue;
        }
        let origin = region
            .get("Position")
            .and_then(NbtValue::as_compound)
            .ok_or("Litematica 区域缺少坐标。")?;
        let origin = ["x", "y", "z"].map(|axis| origin.get(axis).and_then(NbtValue::as_i32));
        let [Some(x), Some(y), Some(z)] = origin else {
            return Err("Litematica 区域的坐标无效。".into());
        };
        for entry in entries {
            let tag = entry
                .as_compound()
                .ok_or("Litematica 包含无效的实体条目。")?;
            let pos = position(tag.get("Pos"), [x, y, z])?;
            let block_pos = pos.map(|value| value.floor() as i32);
            check_position(block_pos)?;
            entities.push(WorldEntity {
                pos,
                block_pos,
                nbt: RawNbt::from_nbt(Edition::Java, tag),
            });
        }
    }
    Ok(entities)
}

fn position_tag(pos: [f64; 3]) -> NbtValue {
    NbtValue::List(pos.into_iter().map(NbtValue::Double).collect())
}

impl WorldEntity {
    pub fn bounds_positions(&self) -> [[i32; 3]; 2] {
        [
            self.block_pos,
            self.pos.map(|coordinate| coordinate.floor() as i32),
        ]
    }

    pub fn to_template(&self, offset: [i32; 3]) -> Result<NbtValue, String> {
        let pos = std::array::from_fn(|axis| self.pos[axis] - f64::from(offset[axis]));
        let block_pos = std::array::from_fn(|axis| self.block_pos[axis] - offset[axis]);
        let mut nbt = self.nbt.to_nbt_with_position()?;
        nbt.insert("Pos".into(), position_tag(pos));
        Ok(NbtValue::Compound(super::nbt_compound([
            ("pos", position_tag(pos)),
            ("blockPos", nbt_vector(block_pos)),
            ("nbt", NbtValue::Compound(nbt)),
        ])))
    }

    pub fn to_litematic(
        &self,
        offset: [i32; 3],
        origin: [i32; 3],
        entity_nodes: &mut usize,
    ) -> Result<Entity, String> {
        let pos =
            std::array::from_fn(|axis| self.pos[axis] + f64::from(origin[axis] - offset[axis]));
        let mut nbt = self.nbt.to_nbt_with_position()?;
        nbt.remove("Pos");
        super::validate_java_nbt_compound(&nbt, 4, entity_nodes)?;
        let id = nbt
            .get("id")
            .or_else(|| nbt.get("Id"))
            .and_then(NbtValue::as_string)
            .ok_or("Java 实体 NBT 缺少 id。")?
            .clone();
        // The adapter's NBT wrapper forwards every original tag, including modded IDs.
        Entity::from_nbt(
            &super::nbt_compound([
                ("id", NbtValue::String(id)),
                ("Pos", position_tag(pos)),
                ("NBT", NbtValue::Compound(nbt)),
            ])
            .into_quartz_nbt(),
        )
    }
}

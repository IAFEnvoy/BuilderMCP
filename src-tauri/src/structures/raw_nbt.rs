use nucleation::nbt::{NbtMap, NbtValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Edition {
    Java,
    Bedrock,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct RawNbt {
    pub edition: Edition,
    tags: RawCompound,
}

type RawCompound = BTreeMap<String, Tag>;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
enum Tag {
    Byte(i8),
    Short(i16),
    Int(i32),
    Long(String),
    Float(Value),
    Double(Value),
    ByteArray(Vec<i8>),
    String(String),
    List(Vec<Tag>),
    Compound(RawCompound),
    IntArray(Vec<i32>),
    LongArray(Vec<String>),
}

pub(super) fn payload(tag: &NbtMap, litematic: bool) -> NbtMap {
    let mut result = tag.clone();
    for key in ["x", "y", "z", "Pos"] {
        result.remove(key);
    }
    if litematic {
        if let Some(alias) = result.remove("Id") {
            match result.get("id") {
                None => {
                    result.insert("id".into(), alias);
                }
                Some(id) if id != &alias => {
                    result.insert("Id".into(), alias);
                }
                _ => {}
            }
        }
    }
    result
}

fn raw_float(value: f64) -> Value {
    if value == 0.0 && value.is_sign_negative() {
        json!("-0")
    } else if value.is_finite() {
        json!(value)
    } else if value.is_nan() {
        json!("NaN")
    } else if value.is_sign_negative() {
        json!("-Infinity")
    } else {
        json!("Infinity")
    }
}

fn float(value: &Value) -> Result<f64, String> {
    match value.as_str() {
        Some("-0") => Ok(-0.0),
        Some("NaN") => Ok(f64::NAN),
        Some("Infinity") => Ok(f64::INFINITY),
        Some("-Infinity") => Ok(f64::NEG_INFINITY),
        _ => value.as_f64().ok_or_else(|| "无效的 NBT 浮点数。".into()),
    }
}

fn long(value: &str) -> Result<i64, String> {
    value.parse().map_err(|_| "无效的 NBT long 值。".into())
}

fn from_map(map: &NbtMap) -> RawCompound {
    map.iter()
        .map(|(key, value)| (key.clone(), Tag::from_nbt(value)))
        .collect()
}

fn to_map(map: &RawCompound) -> Result<NbtMap, String> {
    let mut result = NbtMap::new();
    for (key, value) in map {
        result.insert(key.clone(), value.to_nbt()?);
    }
    Ok(result)
}

impl RawNbt {
    pub fn from_nbt(edition: Edition, map: &NbtMap) -> Self {
        Self {
            edition,
            tags: from_map(map),
        }
    }

    pub fn to_nbt(&self) -> Result<NbtMap, String> {
        Ok(payload(&self.to_nbt_with_position()?, false))
    }

    pub fn to_nbt_with_position(&self) -> Result<NbtMap, String> {
        to_map(&self.tags)
    }
}

impl Tag {
    fn from_nbt(value: &NbtValue) -> Self {
        match value {
            NbtValue::Byte(value) => Self::Byte(*value),
            NbtValue::Short(value) => Self::Short(*value),
            NbtValue::Int(value) => Self::Int(*value),
            NbtValue::Long(value) => Self::Long(value.to_string()),
            NbtValue::Float(value) => Self::Float(raw_float(f64::from(*value))),
            NbtValue::Double(value) => Self::Double(raw_float(*value)),
            NbtValue::ByteArray(value) => Self::ByteArray(value.clone()),
            NbtValue::String(value) => Self::String(value.clone()),
            NbtValue::List(value) => Self::List(value.iter().map(Self::from_nbt).collect()),
            NbtValue::Compound(value) => Self::Compound(from_map(value)),
            NbtValue::IntArray(value) => Self::IntArray(value.clone()),
            NbtValue::LongArray(value) => {
                Self::LongArray(value.iter().map(i64::to_string).collect())
            }
        }
    }

    fn to_nbt(&self) -> Result<NbtValue, String> {
        Ok(match self {
            Self::Byte(value) => NbtValue::Byte(*value),
            Self::Short(value) => NbtValue::Short(*value),
            Self::Int(value) => NbtValue::Int(*value),
            Self::Long(value) => NbtValue::Long(long(value)?),
            Self::Float(value) => {
                let wide = float(value)?;
                let narrow = wide as f32;
                if wide.is_finite() && !narrow.is_finite() {
                    return Err("NBT float 超出范围。".into());
                }
                NbtValue::Float(narrow)
            }
            Self::Double(value) => NbtValue::Double(float(value)?),
            Self::ByteArray(value) => NbtValue::ByteArray(value.clone()),
            Self::String(value) => NbtValue::String(value.clone()),
            Self::List(value) => {
                if let Some(first) = value.first()
                    && value
                        .iter()
                        .any(|tag| std::mem::discriminant(tag) != std::mem::discriminant(first))
                {
                    return Err("NBT list 的元素类型必须一致。".into());
                }
                NbtValue::List(value.iter().map(Self::to_nbt).collect::<Result<_, _>>()?)
            }
            Self::Compound(value) => NbtValue::Compound(to_map(value)?),
            Self::IntArray(value) => NbtValue::IntArray(value.clone()),
            Self::LongArray(value) => NbtValue::LongArray(
                value
                    .iter()
                    .map(|value| long(value))
                    .collect::<Result<_, _>>()?,
            ),
        })
    }
}

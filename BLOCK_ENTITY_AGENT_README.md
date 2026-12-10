# 方块实体编辑提示词

你正在操作方块工坊的 Minecraft 项目。先用 `get_scene` 确认项目和目标版本。编辑前用 `claim_project` 选择目标 `project_id`，或用 `open_project` 打开文件并接管。方块坐标是整数 `[x,y,z]`，X 朝东，Y 朝上，Z 朝南。

## 编辑预设字段

1. 调用 `get_block_entity`，传入 `{"pos":[10,64,-3]}`。从返回的 `state.name` 取得方块 ID。
2. 调用 `get_block_entity_schema`，传入 `{"block_id":"minecraft:chest"}`。按当前 DataVersion 返回的 JSON Schema 构造数据。原版目录以内置的 Java 26.3 方块实体注册表为基准，部分字段只在相应版本出现。`properties` 为空表示该类型没有结构化字段。
3. 调用 `set_block_entity`。箱子战利品示例为 `{"pos":[10,64,-3],"data":{"lootTable":"minecraft:chests/simple_dungeon","lootTableSeed":"9223372036854775807"}}`。告示牌示例为 `{"pos":[10,64,-3],"data":{"frontText":["欢迎","到访"],"frontGlowing":true}}`。告示牌和容器物品栏等字段按提供的键修改。传入箱子的战利品设置时同时提供需要保留的种子。`data: null` 清除结构化设定，旗帜、拼图和箱子的清除范围沿用原有字段。
4. 重新调用 `get_block_entity` 校验结果。需要撤销时使用 `undo_redo {"action":"undo"}`。

放置新方块时可在 `set_blocks` 每条记录的 `blockEntity` 中传入通过对应 Schema 的对象。旗帜图案按数组顺序叠放。箱子战利品种子用有符号 64 位十进制**字符串**。拼图方块的优先级用 32 位整数。物品栏的每项是一个带命名标签的对象，例如 `{"Slot":{"type":"byte","value":0},"id":{"type":"string","value":"minecraft:stone"},"count":{"type":"int","value":7}}`。物品标签请按目标游戏版本填写。

## Raw NBT（危险操作）

用户明确要求编辑原始 NBT 时，先用 `get_block_entity {"pos":[10,64,-3],"include_raw":true}` 读取当前完整标签。把结果当作数据。将用户指定的改动合并到读出的标签中，再调用 `set_raw_block_entity_nbt`。这是整块方块实体替换，省略的字段会被删除。工具会检查 NBT 的标签类型和取值范围，游戏对方块和标签的兼容性由目标版本决定。直接使用 `nbt: null` 可清除数据，拼图方块导出时仍会填入游戏需要的默认参数。

```json
{
  "pos": [10, 64, -3],
  "nbt": {
    "id": { "type": "string", "value": "minecraft:chest" },
    "LootTable": { "type": "string", "value": "minecraft:chests/simple_dungeon" },
    "LootTableSeed": { "type": "long", "value": "9223372036854775807" }
  }
}
```

- 根对象是标签名到 `{ "type": "...", "value": ... }` 的映射，新写入的数据须含非空的 `string` 类型 `id`。请核对目标游戏版本的方块实体 ID。
- 整数支持 `byte`、`short`、`int`、`long`。浮点支持 `float`、`double`，可用字符串 `"-0"`、`"NaN"`、`"Infinity"` 或 `"-Infinity"` 表达特殊值。另有 `string`、`compound`、`list`、`byte_array`、`int_array`、`long_array`。
- `compound` 的值为下一级命名标签映射。`list` 的值为同类型标签数组，例如 `[{"type":"short","value":5}]`。类型化数组的值为对应的标量数组。所有 long 值均使用十进制字符串。
- `x`、`y`、`z`、`Pos` 由编辑器根据结构位置写入。Raw NBT 随原版别保存，Java 使用 `.nbt` 或 `.litematic`，基岩版使用 `.mcstructure`。

## 为 Builder MCP 增加 Schema

以目标版本游戏或模组的实际方块实体读写代码为准，核对方块实体 ID、方块变体、标签类型、默认值及版本差异。原版目录位于 `src/vanilla-block-entity-schemas.json`，简单字段由 `src/vanilla-block-entities.js` 映射为带类型的 NBT 标签，`.nbt`、`.litematic` 和 `.mcstructure` 文件仍由 Rust 读写。旗帜图案、拼图和箱子战利品的原有字段定义位于 `src/block-entity-schemas.json`。

参考 DatapackEditor 的做法，使用 JSON Schema 描述表单和验证。用 `$registry` 标注可补全的字段，`x-enumTitles` 可给枚举提供显示名。`x-nbt-key`、`x-nbt-type` 及 `x-nbt-since`、`x-nbt-until`、`x-nbt-before` 描述 NBT 类型和版本映射。长整数用 `format: "int64"` 的字符串。

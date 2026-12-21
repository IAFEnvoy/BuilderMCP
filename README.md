# 方块工坊 · Builder MCP

用 Tauri 2 和 Three.js 搭建 Minecraft 建筑。桌面应用提供 3D 编辑器和本机 MCP 服务，两者编辑同一个场景并共享撤销历史。

## 启动

Windows 开发环境需要 Node.js、Rust 的 MSVC 工具链和 WebView2。当前项目使用 Node.js 24 和 Rust 1.95 验证。

```powershell
npm ci
npm run tauri dev
```

用 `npm run tauri build` 构建桌面程序和安装包。只构建可执行文件时，运行 `npm run tauri build -- --no-bundle`。

## 发布

发版前提高 `src-tauri/Cargo.toml` 中的版本，连同更新后的 `src-tauri/Cargo.lock` 一起提交。推送到 `main` 时，如果最新提交的标题以 `release:` 开头，构建成功后会按 Cargo 版本发布到 `v<版本号>` 并生成 Release 说明。Windows x64 提供 `.exe`，Linux x64、macOS Intel 和 Apple Silicon 各自的 `.tar.gz` 内含可执行文件并保留执行权限。

## 编辑建筑

- 启动时画布为空，导入的全局资源包会自动加载到方块库。点「新建」可开始另一座建筑。
- 在方块库打开「色卡」，选取或输入十六进制颜色，设置显示数量和方块形状。查询结果按色差排序，显示代表色、相似度和 ΔE。点击结果可将该方块设为画笔。
- 「文件 → 打开文件」读取 Java 版结构 `.nbt` 和 Litematica 投影 `.litematic`，保留方块状态和 Java DataVersion。Litematica 的多个区域会合并到同一场景。桌面版和 MCP 还支持基岩版结构 `.mcstructure`。编辑后用「文件 → 保存」更新当前文件，首次保存时可在右上角「导出」选择格式。
- 当前项目有修改时，新建、打开或关闭窗口前会提示保存。可选择「保存」「不保存」或「取消」。尚未保存过的项目可在弹窗中选择结构格式。
- 顶部菜单会标出快捷键。`Ctrl+N` 新建，`Ctrl+O` 打开，`Ctrl+S` 保存，`Ctrl+W` 关闭当前标签页，`Ctrl+Shift+E` 打开导出菜单。按 `F1` 可查看其他快捷键。
- 在三维视图工具栏点击「录制操作」开始记录编辑，再点一次结束。点击「回放操作」后，从录制时的建筑开始，每 0.2 秒重现一次方块编辑，并固定在开始回放时的相机视角。可用 `Esc` 停止回放。当前项目会话可重复播放最近一段录制。
- 在方块库用 Mod ID 下拉框按方块 ID 的命名空间筛选，也可以同时搜索名称或资源 ID、选择类别。点击方块可切换画笔，有可调属性的方块会同时打开设置浮层。
- 点击方块卡片上的星标收藏或取消收藏。方块库顶部的「收藏」可以和搜索、Mod ID、类别一起筛选。收藏按方块 ID 保存，可跨项目和重启使用。
- 左键使用当前工具，中键单击吸取方块，拖动旋转视角，右键拖动平移，滚轮缩放。底部可输入铺设方块的工作层 Y 坐标。
- 工具栏的「斜视」和「等轴」会绕当前取景中心旋转相机，保留缩放和投影。视口右上角可切换「透视」和「正交」。「导出 → 透明图片」按当前取景渲染建筑，PNG 最长边为 1920 像素。
- 方块纹理按同名 `.png.mcmeta` 中的 `animation` 设置循环播放。视口截图、透明 PNG 和 MCP 的方块渲染使用当前动画帧。方块库和画笔缩略图使用首个有效帧。
- 用选取工具点击方块，按住 Shift 多选。检查器顶部可修改选中方块的朝向、轴向等状态，多选时可批量修改共有属性。用区域选取或填充工具标记两个角点。检查器可移动选区原点、绕 Y 轴旋转 90°，或把选区缩放到三个轴的整数尺寸。
- 选好画笔后，在三维视图工具栏点「替换方块」或按 `R`。点击已有方块可替换单块，点击选区内的方块可替换整个选区。
- 选中方块后用 `Ctrl+C` 复制，按 `Ctrl+V` 显示粘贴预览，再点击视口放置。`Esc` 取消预览。粘贴以选区包围盒的最小角为原点，复制的方块会覆盖对应位置，空格会保留目标方块。整次粘贴可以撤销，剪贴板可在同一窗口内重复使用或跨项目使用。
- 保存 `.litematic` 和 `.mcstructure` 项目时保留场景坐标。导入游戏导出的 `.mcstructure` 时使用局部坐标。保存 `.nbt` 时，有负坐标的轴会平移到从 0 开始。
- 箱子、陷阱箱、末影箱、铜箱子和潜影盒使用导入资源里的实体贴图显示闭合模型。铜箱子支持各氧化阶段、涂蜡变体和双箱左右半部。屏障、光源和结构空位在视口中显示可选取的图标，导出透明建筑图时隐藏。
- 单选旗帜或拼图方块后，可在检查器编辑图案或拼接参数。复制、移动和保存 Java `.nbt`、`.litematic` 时会保留这些数据。基岩版 `.mcstructure` 读写仍限于方块及其状态。
- 基岩版结构可读取 v1、v2 及 zlib 压缩的 v2，保存为小端 NBT v1。Java 与基岩版的方块及状态通过 Nucleation 的映射转换，基岩版附加包方块在目标游戏中需要相应的附加包。
- 结构文件的根级 `BuilderMCP` 标签记录导出软件版本 `SoftwareVersion`，以及实际放置的非空气方块所用的命名空间 `BlockNamespaces`。
- 项目设置中的 Minecraft 版本用于 Java 版导出，默认使用 1.21.1。导入的 Java 文件版本如果未收录，可在设置中选择「保留原版本」。[Minecraft Wiki 数据版本表](https://zh.minecraft.wiki/w/数据版本)
- 从「文件 → 应用设置」或按 `Ctrl+,` 可设置方块语言、新建项目的默认 Java 版版本和场景方块上限，也可打开 MCP 设置。方块上限默认 2,147,483,648（2³¹），重启后保留。超过 100 万个方块可能造成编辑和渲染卡顿。已有建筑超过新上限时，仍可打开、保存和删减方块，会增加方块总数的编辑将被拒绝。

## 结构生成测试

在「工具 → 结构生成测试」选取 Java 数据包的目录。编辑器读取 `data/<命名空间>/worldgen/structure`、`worldgen/template_pool` 和 `structure` 或旧版 `structures` 下的 NBT 模板。可以从生成配置、起始模板池或单个模板开始。已打开的 Java 项目含有拼图方块时也可作为起点，单选一个拼图方块可只从该连接开始展开。

「生成配置 JSON」接受原版 `worldgen/structure` 配置。引用的池和模板由已选目录提供。也可以导入一个独立 JSON，使用 `generation` 填原版配置，`pools` 填模板池 ID 到原版模板池 JSON 的映射，`templates` 填模板 ID 到 `{"size":[1,1,1],"blocks":[{"pos":[0,0,0],"state":"minecraft:stone"}]}` 的映射。内联拼图方块的 `state.properties.orientation` 和 `blockEntity` 使用与编辑器相同的字段。

生成结果在新标签中以 3D 展示，可以编辑和导出。检查器显示模板、深度、旋转和诊断。点击「重新生成」会在该标签用同一套输入和新的随机种子生成预览。已经修改或保存的结果会保留，下一次生成会另开标签。相同输入与种子会产生相同的预览结果。预览在平坦空间测试模板拼接，跳过地形、模板处理器和地物生成，随机顺序与游戏世界生成可能不同。

MCP 可用 `test_jigsaw_generation` 运行同一套预览。例如 `{"datapack_path":"D:/packs/my-pack","structure_id":"demo:village","seed":"42","keep_jigsaws":true}`。也可用 `config_path` 读取配置文件，用 `config` 直接传配置，或用 `from_project: true` 从会话当前项目开始。生成结果会在新标签中打开并由该会话接管，返回项目 ID、方块数、范围、模板清单和诊断。之后传 `{"reroll":true}` 随机重掷，或加 `"seed":"43"` 指定种子。用 `capture_screenshot` 或 `list_blocks` 检查当前结果。

## 全局资源包

在左下角「资源包」点「导入 ZIP / JAR」可同时选择多个 `.zip` 资源包、Minecraft 客户端或模组的 `.jar`。「批量导入目录」会按文件名顺序导入所选目录直接包含的 ZIP 和 JAR。「导入解包资源包」接受带有 `assets` 的资源根目录，例如模组的 `src/main/resources` 或 `src/generated/resources`。

桌面版在应用数据目录保存资源包的路径和顺序，所有项目共享这些记录。管理界面会显示每个包的来源路径。启动时从原路径读取最新内容，缺失或损坏的包会保留条目并显示失败原因，其余包继续加载。移除条目只删除路径记录。旧版导入的资源包使用当时保存在应用数据目录中的文件，因为旧记录没有原始路径。

「文件 → 打开文件」可多选结构，也可以一次将多个文件拖进窗口。`.nbt`、`.litematic` 和桌面版支持的 `.mcstructure` 各自在菜单下方打开为项目标签，`.zip` 和 `.jar` 导入全局资源包。各标签共用方块库、搜索筛选、画笔、剪贴板和视图设置。切换时沿用当前相机方向和投影方式，自动对准当前结构。每个项目各自保留结构、选区和撤销记录，关闭有修改的标签或窗口时会提示保存。

在资源包管理（Ctrl+Shift+P）里可按版本分组。原有资源归入「默认」，可将它重命名为 1.20.1，再新建 1.21.1，或复制当前组后替换客户端 JAR。复制只共享文件引用，移除和排序互不影响。清空后可删除分组。所有项目共用当前组，MCP 导入也进入当前组；重启后恢复上次选择。切换时会重新读取源文件，请保留原路径。

拖动资源包左侧的把手调整顺序。也可选中把手后使用 ↑ 和 ↓。应用从下往上加载，上层的同名资源优先，顺序修改后立即应用并在下次启动时恢复。新导入的包放在最上方。

桌面版可点击资源包右侧的「重新加载」，从原路径刷新方块库和场景中的资源。重载失败时，条目会显示原因，编辑器继续使用上次成功加载的资源（如有）。启动、导入或重载时，方块库和资源包管理窗口会显示加载进度。

方块库、视口和画笔使用全局资源包提供的方块定义、模型和纹理。缺少模型时显示紫黑棋盘格方块，缺少纹理时在模型对应表面显示棋盘格。视口支持 `variants`、`multipart`、模型继承、元素旋转、UV 和半透明材质。方块库优先用 `items` 指定的库存模型，兼容旧版 `models/item`，并应用 GUI 变换和染色。动画纹理使用首帧。需要原版模型和纹理的第三方资源包可放在对应版本的 Minecraft 客户端 JAR 上方。

视口根据模型 JSON 和 Create 风格的 `*_connected.png` 图集渲染连接纹理。相邻同类方块会按面方向、模型 UV 和可见边角选取图块，编辑、回放和场景截图会应用这一效果。依赖模组运行时数据的连通规则仍按编辑器可读取的模型和方块状态预览。[Create 图集布局](https://github.com/Creators-of-Create/Create/blob/mc1.21.1-6.0.10/src/main/java/com/simibubi/create/foundation/block/connected/AllCTTypes.java)

方块库上方可以切换方块语言，默认简体中文，选择会随应用保存。ZIP、JAR 和文件夹里的 `assets/<namespace>/lang` 会自动提供语言选项，支持 JSON 和旧版 `.lang`。导入原版客户端 JAR 后，编辑器也会按对应版本读取 Minecraft 或 Gradle 的语言缓存，必要时从 Mojang 获取语言文件并保存到 AppData。

方块名称先查所选语言，缺失时逐条回退到美式英语。每种语言依次查找 `block.<namespace>.<path>` 和 `item.<namespace>.<path>`，同名翻译键优先用导入资源包的值。两种语言都缺失时显示 `block.<namespace>.<path>` 原文。资源 ID 中的 `/` 会按 Minecraft 译名规则转换成 `.`。

## MCP 接入

在此项目的 Codex 会话中可用 `$builder-mcp` 引导 AI 选材、搭建、截图和保存。[Builder MCP 技能](.agents/skills/builder-mcp/SKILL.md)

启动桌面应用后，从「工具 → MCP 设置」复制地址。客户端选用 **Streamable HTTP**。可用以下配置的客户端将这段内容加入 MCP 配置。

```json
{
  "mcpServers": {
    "buildermcp": {
      "url": "http://127.0.0.1:38741/mcp"
    }
  }
}
```

服务监听本机回环地址。桌面版可在「MCP 设置」中应用新端口并复制新地址。端口被占用时，现有地址继续可用。首次启动使用 `BUILDER_MCP_PORT` 或默认端口 `38741`，之后优先使用保存的端口。

访问权限可选「不允许」「只读」「读写」，默认读写并记住选择。只读可查询场景和方块数据，获取截图、模型预览和回放导出进度。读写可编辑场景和操作文件，导入资源包另需临时授权。

| 操作 | MCP 工具 |
| --- | --- |
| 新建、打开和保存结构 | `new_project`、`open_project`、`save_project` |
| 读取场景、方块及状态 | `get_scene`、`list_blocks`、`search_palette`、`search_palette_by_color` |
| 接管或释放项目 | `claim_project`、`release_project` |
| 预览拼图结构生成 | `test_jigsaw_generation` |
| 读取和编辑方块实体 | `get_block_entity_schema`、`get_block_entity`、`set_block_entity` |
| 替换方块实体的 Raw NBT（危险操作） | `set_raw_block_entity_nbt` |
| 导入全局资源包 | `import_resource_pack` |
| 放置、替换、填充、删除 | `set_blocks`、`fill_box`、`remove_box` |
| 选区、移动、旋转、缩放和撤销 | `select_box`、`transform_selection`、`undo_redo` |
| 复制和粘贴选区 | `copy_selection`、`paste_selection` |
| 相机和截图 | `set_camera`、`capture_screenshot` |
| 录制操作和导出回放 | `start_recording`、`stop_recording`、`export_replay`、`get_replay_export` |
| 预览方块状态 | `render_block_states` |
| 导出建筑 | `export_structure` |

「工具 → MCP 设置」显示每个已连接的会话及其接管的项目。被接管的标签有 **MCP** 标记。每个会话同时接管一个项目，每个项目只允许一个会话接管。编辑器用户仍可操作项目，其他会话可用只读工具查看。

`get_scene` 返回 `openProjects` 中每个标签的 `projectId` 和 `mcpOwner`。用 `claim_project {"project_id":"…"}` 明确选择目标，或用 `open_project`、`new_project` 打开并接管。首次编辑可自动接管空闲的当前标签。之后即使用户切换标签，编辑、撤销和保存也作用于接管的项目。视图操作会切到该项目。批量打开时接管第一个成功打开的项目。

可以在会话列表中点击「释放接管」，或由 Agent 调用 `release_project`。会话断开、空闲超时、关闭标签或关闭读写权限都会释放接管。主动释放后，该会话再次编辑前须先选定项目。

`search_palette` 可传 `"mod_id": "minecraft"` 只查原版方块，也可以同时传 `query` 搜索名称。

`search_palette_by_color` 接受 `{"color":"#A84F32","limit":12,"full_block":true}`。颜色可用三位或六位十六进制，`limit` 为 1–100，默认 20。`full_block` 为 `true` 时只查完整方块，为 `false` 时只查非完整方块，省略时查全部。完整方块的默认模型覆盖一格的六个外侧面，透明的玻璃方块也符合条件。

代表色来自当前资源包中默认方块模型的纹理，按模型面面积和像素透明度加权，使用动画首帧和编辑器的方块染色。缺少可采样纹理的方块不参与匹配。查询在 CIE L*a*b* 中以 CIEDE2000 色差 `deltaE` 升序排列，`similarity` 为 `max(0, 100 - deltaE)`。

`import_resource_pack` 接受运行编辑器的机器上的绝对 `path`。桌面版按原路径链接 ZIP、JAR 和包含 `assets` 的解包资源包目录。用户需要先在「工具 → MCP 设置」勾选「允许 MCP 导入资源包」。权限仅在本次编辑器会话有效。导入成功后，新包位于全局资源包列表顶部，可用 `search_palette` 查询方块。

调用 `select_box` 和 `copy_selection` 后，向 `paste_selection` 传入目标 `origin` 即可放置副本。每个 MCP 会话有自己的剪贴板，可以跨该会话接管的不同项目粘贴。

流水化制作可以依次调用 `new_project`、放置方块和 `save_project`，再用 `open_project` 打开返回的路径。`open_project` 和 `save_project` 接受运行编辑器的机器上的绝对路径。省略保存路径时会更新当前文件，首次保存则在应用数据目录的 `exports` 下生成文件，默认使用 `.litematic`。保存基岩版时可指定 `.mcstructure` 路径，或传 `{"format":"mcstructure"}`。

`new_project` 可传 `"minecraft_version": "1.21.1"` 指定 Java 版导出版本。`get_scene`、`new_project` 和 `open_project` 返回可识别的 `minecraftVersion`。

`open_project` 也可传入 `paths` 批量打开标签，并返回每个打开失败的文件及原因。增加 `"side_by_side": true` 会将至少两个成功打开的文件放入并排工作区，并把整个工作区接管给当前 MCP Session。之后可传单个 `path` 或多个 `paths` 并设置 `"append": true`，将新文件加到当前 Session 已接管的工作区右侧。`appended` 列出本次新增的源文件，重复路径只计一次，已在工作区里的文件会跳过。`get_scene` 的 `editBounds` 会列出各源文件路径、项目 ID、原始边界和并排视图中的边界。工作区包含至少两个有效文件时会返回 `workspace`。读取失败的文件会记录在 `failed`，若文件无法合入工作区则返回 `workspaceError` 并保留原工作区。用 `save_project {}` 会保存所有修改过的源文件，并返回各文件结果。传入已打开的 `path` 可切换到对应标签，`get_scene` 的 `openProjects` 列出当前标签。调用方可传 `discard_unsaved: true` 明确允许替换有未保存改动的当前项目。向指定的已有路径保存时可传 `overwrite: true` 覆盖文件。`export_structure` 会在 `exports` 生成独立副本，并以建筑包围盒的最小坐标为局部原点。

工具使用 `[x, y, z]` 坐标，+X 朝东、+Y 朝上、+Z 朝南。例如用 `fill_box` 创建石砖地基，然后调用 `capture_screenshot` 查看视口。

```json
{
  "from": [0, 0, 0],
  "to": [10, 0, 8],
  "state": "minecraft:stone_bricks"
}
```

`set_camera` 可传 `{"projection":"orthographic"}` 切换正交投影，或传 `{"preset":"isometric"}` 直接取等轴视角。

`capture_screenshot` 返回 PNG 图像内容。传入 `{"transparent":true,"width":1600}` 可按当前取景渲染透明底建筑图，最长边为 1600 像素。默认截图模式下，`width` 限制截图宽度。

先调用 `start_recording`，再执行搭建操作，最后用 `stop_recording` 结束录制。`export_replay` 使用调用时的相机导出 WebM，按每步 0.2 秒播放。可传入绝对 `.webm` 路径，或省略 `path` 让应用在 `exports` 目录生成文件。向 `get_replay_export` 传入 `{"export_id":"上一步返回的 exportId"}` 查询，`status` 为 `completed` 时会返回 `path` 和 `bytes`。

回放或渲染回放视频时，MCP 会拒绝对当前回放项目的编辑、撤销、重新载入和相机操作。回放结束或取消后可继续操作。`list_blocks` 读取项目数据，`capture_screenshot` 截取视口正在显示的回放帧。

`render_block_states` 使用已导入的资源包渲染 1 至 32 个方块状态，按输入顺序返回 256×256 的透明背景 PNG。缺少模型或纹理时使用紫黑棋盘格，空气返回空白图。`follow_camera` 默认为 `false`，使用默认斜视角。设为 `true` 时，预览沿用当前视口的相机方向和投影方式，并将对应方块居中。

单选方块后，右侧检查器按内置 JSON Schema 生成 Java 版表单。目录覆盖 Java 26.3 的 49 种原版方块实体类型，表单按 DataVersion 提供字段，包括告示牌文字、容器物品栏和头颅档案。点击「Raw NBT（危险操作）」可检查、替换或清除整个方块实体。Raw NBT 使用带标签类型的 JSON。结构化修改保留其他 Raw NBT 字段，两种修改均可撤销。

Java `.nbt`、`.litematic` 和基岩版 `.mcstructure` 都能保存本版别的方块实体和盔甲架等独立实体。独立实体的数据随文件保存，导出时按结构原点换算位置。包含无法跨版写入的实体数据时，保存会报错并保留目标文件。

Agent 可经 `prompts/list` 发现 `edit_block_entities`，再经 `prompts/get` 读取提示词。独立的文档包含 MCP 参数、带类型的 NBT 示例和扩展 Schema 的约定。[方块实体编辑提示词](BLOCK_ENTITY_AGENT_README.md)

MCP 写入或预览旗帜时可传入 `blockEntity` 和旗帜状态。拼图方块的 `blockEntity` 可设置 `name`、`target`、`pool`、`final_state`、`joint` 和两个优先级。

```json
{
  "states": [
    "minecraft:stone_bricks",
    { "name": "minecraft:spruce_stairs", "properties": { "facing": "east", "half": "top" } }
  ],
  "follow_camera": true
}
```

普通箱子、陷阱箱和铜箱子可在右侧设置战利品表，数据随 Java `.nbt` 和 `.litematic` 保存。MCP 的 `set_blocks` 可传入 `blockEntity: {"lootTable":"minecraft:chests/simple_dungeon","lootTableSeed":"9223372036854775807"}`。种子用有符号 64 位十进制字符串表示，省略或设为 `"0"` 时由游戏随机生成。

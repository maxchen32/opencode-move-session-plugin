# opencode-move-session-plugin

[English](README.en.md)

一个 [opencode](https://opencode.ai) 插件，提供 `/move-session` 斜杠命令，把当前会话搬到另一个项目目录。所有逻辑都在插件进程内直接执行，全程不经过模型。支持 Windows、Linux 和 macOS。

本分支是 v2 实现，需要 opencode v2.0.0 或更新版本；opencode v1.x 请用 `v1` 分支。

## 用法

```text
/move-session <目标目录 | 项目名>
```

`<目标目录 | 项目名>` 支持以下几种写法：

- 绝对路径：`E:\repo\subdir` 或 `/Users/me/code/repo`
- 家目录缩写：`~/Projects/foo`
- 相对路径：`../sibling`
- 已知项目的名字：直接写项目目录名即可（不区分大小写），比如 `myrepo`

路径或项目名外面加引号也可以，前后引号会被去掉。

已知项目的名字先按相对当前目录的路径判断，目录真实存在就用它；否则只读查询 opencode 数据库的 `project` 表，按目录名的 basename 做不区分大小写的匹配。同名项目有多个时，当前项目优先，否则报错并列出全部候选，让你改用完整路径。数据库读不到（自定义后端、权限问题等）时，名字解析退化为按普通路径处理，不会报错。

`here`、`home`、`projects` 这类固定短语在 v2 中已移除，只保留路径和项目名。

## 它解决什么问题

opencode 会把每个会话绑定到一个项目上（存在 `project_id`、`directory`、`path` 这几列里）。会话一旦建立，就没有内置的办法把它挪到别的目录——目标目录的会话列表看不到它，因为这几列还指向旧位置。

本插件在 `command.transform` 里注册一个服务端命令，执行时完成整个搬家过程：

1. 先解析目标路径（纯代码判断，确定性的，不需要模型参与）。
2. 调用 opencode 原生的 `session.move`，由 opencode 自己更新数据库，把根会话及其子会话迁到新位置。

插件不直接写数据库，也不改会话历史。命令在服务端插件进程里跑完就返回，不产生用户消息，模型一次都不会被调用。

所以聊天记录里不会留下 `/move-session` 的痕迹，也不会产生需要事后清理的子代理会话。v2 不再弹 toast，会话本身切到新目录就是反馈。

## 文件构成

| 文件 | 作用 |
|---|---|
| `plugins/move-session.js` | 全部核心逻辑：路径解析、裸项目名的只读查询、调用原生 `session.move` |

v1 还需要一个 `commands/move-session.md` 空壳命令来把 `/move-session` 注册出来；v2 不需要它，留着反而可能盖住插件注册的同名命令。

## 安装

### 使用安装脚本

Windows 下运行：

```powershell
.\install.ps1
```

Linux 和 macOS 下运行：

```sh
./install.sh            # 可以用 OPENCODE_CONFIG_DIR 指定其他配置目录
```

脚本只负责把上面那个文件复制到 opencode 的配置目录。目录按 opencode 自己的规则找：`OPENCODE_CONFIG_DIR` → `XDG_CONFIG_HOME/opencode` → `~/.config/opencode`（Windows 下最后一项是 `%USERPROFILE%\.config\opencode`）。注意 `OPENCODE_CONFIG_DIR` 是替换而不是追加：设了它，插件就必须装在那里，opencode 不会再去扫描 `~/.config/opencode`。如果检测到旧版（包括 v1 分支和更早的 bash / PowerShell 版本）留下的同名命令或其他文件，就会显示一条警告。确认旧版可以删除后带 `-RemoveLegacy` 或 `--remove-legacy` 参数重新跑一次安装脚本，或者自己手动删掉那些文件。装好后重启 opencode 即可生效。

### 手动安装

手动安装就是把仓库里的插件复制到 opencode 的配置目录下：

- `plugins/move-session.js` → `~/.config/opencode/plugins/`（Windows 为 `%USERPROFILE%\.config\opencode\plugins\`）

如果设置了 `OPENCODE_CONFIG_DIR` 或 `XDG_CONFIG_HOME`，把上面的 `~/.config/opencode` 换成对应的配置目录。

如果之前装过旧版（`commands/move-session.md`、`session-env.js`、`move-session-auto-undo.js` 或旧的同名命令文件），记得一并删掉，否则同名 `/move-session` 命令会冲突。

## 实现细节

- 会话 ID 直接从命令参数里拿，不需要靠环境变量注入；裸项目名用 `bun:sqlite` 以只读方式打开数据库查询，移动本身交给原生 `session.move`，由它负责读写连接和全部数据库更新。
- `session.path` 按官方公式计算，Windows 上的全局会话存储的是去掉盘符的相对形式，比如 `test/testfolder2`——这部分现在由 opencode 自己维护，插件不再参与。
- `/c/Users` 这种 MSYS 风格盘符前缀的重写只在 Windows 上生效，POSIX 路径不受影响。
- v2 没有 `--debug`：移动由原生服务完成，失败原因直接作为命令错误返回，不会写额外日志。

## 与前代实现的关系

本项目的思路来自 [opencode-move-session](https://github.com/moha-abdi/opencode-move-session.git)（bash 原版）及其 PowerShell 分支：搬家的规则、路径语义完全一致，但把"提示词驱动 LLM 执行脚本"改成了插件内直接执行，因此不再依赖 sqlite3 或 PowerShell，也不会产生子代理会话和待清理的临时文件。去掉LLM调用的原因有如下几点：1. 调用 LLM 可能会产生费用。 2. 有时可能尴尬地发现手头没有可用的 LLM 。 3. LLM 可能不会严格按照skill里写的内容执行，或者理解错skill的内容，产生各种问题。 4. 不受 LLM 的随机因素影响，更加容易调试。 5. 执行速度更快。当然，相应地，这个脚本也失去了用 LLM “智能”地寻找目标路径的功能。

v1 是插件自己直写数据库的实现，保留在仓库的 `v1` 分支；v2 改为调用 opencode 原生的 `session.move`，跨项目移动不再降级为 `global`。

## 注意事项

- 裸项目名依赖 `project` 表。如果 opencode 未来改了 session/project 的表结构或过滤规则，这里也要跟着调整。
- 依赖 opencode v2 的服务端插件 API 和 `ctx.session.move`（v2.0.0 起提供）。
- 远程或服务端模式下，插件跑在 opencode 服务端，要装在服务端那台机器上，并且能读到同一个数据库。
- 命令失败时，服务端表现为一次失败的 `session.command` 请求，属于预期现象。
- 目标路径不做符号链接解析；如果项目路径里有符号链接，项目名匹配可能受影响。

## 卸载

删掉这个文件然后重启 opencode：

```text
~/.config/opencode/plugins/move-session.js
```

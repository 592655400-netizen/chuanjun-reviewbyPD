# 川军战报 · Dota 2 录像 AI 复盘

一个轻量的 Dota 2 赛后复盘工具：**上传 `.dem` 录像 → 自动拉取比赛数据 → AI 教练逐段拆解**。

- 前端：原生 HTML / CSS / JS，无构建步骤
- 后端：零依赖 Node.js（静态站点 + OpenDota 代理 + AI 流式转发）
- 数据：OpenDota 公开比赛接口（无需 Key）
- 模型：任意 OpenAI 兼容接口，默认 `deepseek-v4.1-flash`

> 站点风格参考了朋友的「遗迹内战」，但代码、页面与文案均为独立实现。

---

## 1. 功能

| 模块 | 说明 |
| --- | --- |
| 录像上传 | 拖入 `.dem`，自动读取文件名中的比赛 ID，并解析录像头（地图 / build / 启动时间） |
| 比赛 ID | 不传录像也能直接输入 ID，加载已解析比赛 |
| 数据面板 | 双方阵容、KDA、GPM/XPM、补刀、经济、伤害、装备图标、关键事件时间线 |
| AI 复盘 | 一句话结论 / 阵容分路 / 对线 / 关键转折 / 经济出装 / 双方改进 / MVP |
| 追问 | 复盘后可以继续追问，例如“我方三号位下一场怎么改？” |
| 深度 | 快速（约 700 字）/ 标准（约 1400 字）/ 深度（约 2400 字） |
| 历史 | 战报保存在浏览器 localStorage，可回看 |

---

## 2. 本地运行

需要 **Node.js 18+**（内置 `fetch`）。

```bash
cd chuanjun-review
node server.js
# 打开 http://localhost:3000
```

不配置密钥也能打开页面、加载比赛、上传录像；点击「开始复盘」会提示未配置。

### 配置模型（二选一）

**A. 服务端环境变量（推荐）**

```bash
AI_API_KEY=sk-xxxxxxxx
AI_BASE_URL=https://api.deepseek.com/v1
AI_MODEL=deepseek-v4.1-flash
node server.js
```

**B. 页面右上角「设置」**

填写接口地址、模型 ID、API Key。密钥只存在浏览器 localStorage，请求时随请求体转发给本服务，服务端不落盘、不写日志。

> 模型名称请以你的服务商为准。若对方提供的实际 ID 是 `deepseek-chat` 等，直接在「设置」里改即可。

想先看效果可以开演示模式：

```bash
MOCK_AI=1 node server.js
```

---

## 3. 部署（Render）

> 想要「现在就能发出去的链接」、不想用 GitHub、或想绑自己的域名，看 [DEPLOY.md](./DEPLOY.md)。
> 下面是最常规的一条路。

> 注意：**不能只传静态 HTML**。OpenDota 与模型接口都没有对浏览器开放的 CORS，必须由这个 Node 服务做代理。

1. 把整个 `chuanjun-review` 文件夹推到 GitHub 仓库。
2. Render → **New → Web Service** → 选择仓库。
3. 配置：
   - Runtime：`Node`
   - Build Command：`npm install`
   - Start Command：`npm start`
4. Environment：
   - `AI_API_KEY` = 你的密钥
   - `AI_BASE_URL` = `https://api.deepseek.com/v1`
   - `AI_MODEL` = `deepseek-v4.1-flash`
5. Deploy，等待分配域名即可（免费实例闲置会休眠，首次访问慢十几秒）。

仓库里已带 `render.yaml`，也可以直接用 Blueprint 部署。

其他平台（Railway / Fly.io / 自己的服务器 / Docker）同理：只要能跑 `node server.js` 并暴露 `PORT` 即可。

---

## 4. 使用说明

1. **上传录像**：Dota 2 回放默认在
   `steamapps/common/dota 2 beta/game/dota/replays/<比赛ID>.dem`
   文件名就是比赛 ID，上传后会自动识别。
2. 若文件名被改过，页面会让你手动填比赛 ID（游戏内「比赛历史」或 OpenDota 可查）。
3. 数据加载后，选择复盘深度 → 开始复盘。
4. 复盘完成后可复制、下载 `.md`，或继续追问。

### 关于录像解析

浏览器无法直接解析 `.dem` 的完整战局。本站采用「录像识别 + OpenDota 解析数据」的方案：

- 从文件名取比赛 ID；
- 从录像头读取地图、客户端 build、启动时间，作为复盘上下文；
- 战局数据（阵容、经济、装备、事件）来自 OpenDota 的公开比赛接口。

如果某场比赛 OpenDota 尚未解析（没有 GPM/装备数据），页面会提示换一场，避免 AI 凭空编造。

> 想接自建解析器（如 odota/parser）时，可在 `server.js` 的 `handleAnalyze` 前把 `match` 替换为解析结果，其余逻辑不变。

---

## 5. 目录结构

```
chuanjun-review/
├─ server.js              # 静态站点 + OpenDota 代理 + 录像上传 + AI 流式转发
├─ package.json
├─ render.yaml
├─ .env.example
├─ public/
│  ├─ index.html
│  ├─ styles.css           # 暗金主题
│  ├─ app.js               # 全部交互
│  └─ favicon.svg
└─ test/
   ├─ make_demo.js         # 生成假录像，测试上传/解析
   └─ mock_openai.js       # 本地模拟 OpenAI 流式接口
```

---

## 6. 自定义

- **改提示词 / 分析结构**：`server.js` 里的 `buildMessages()` 与 `DEPTH`。
- **改主题色**：`public/styles.css` 顶部 `:root` 变量。
- **改模型显示名**：页面右上角设置，或 `AI_MODEL`。
- **换数据源**：`handleMatch()` 里替换 OpenDota 请求即可（STRATZ 等需自行处理鉴权）。

---

## 7. 隐私与声明

- 上传的录像只用于识别元数据，保存在系统临时目录，服务重启即清空。
- 不在服务端保存 API Key，不记录对话内容。
- 英雄头像 / 物品图标来自 Valve 的公开 CDN；Dota 2 是 Valve Corporation 的商标，本站与 Valve 无关联。
- AI 输出可能出错，请以录像为准。

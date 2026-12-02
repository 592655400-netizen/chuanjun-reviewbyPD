# 怎么拿到一个「网页地址」

本地 `http://127.0.0.1:3000` 只有你自己能开。要让别人也能访问，需要把站点挂到一个公网地址上。
下面按「省事程度」排序。

---

## 方案 A：现在就要一个链接（临时，电脑开着就能用）

原理：用 SSH 反向隧道把本机 3000 端口映射到公网。不需要账号、不需要域名。

```bash
# 先启动站点
cd chuanjun-review
node server.js

# 另开一个窗口，建隧道（Windows 自带 ssh）
ssh -o StrictHostKeyChecking=no -T -R 80:localhost:3000 nokey@localhost.run
```

终端会打印一行：

```
https://xxxxxxxx.app.lhr.life tunneled with tls termination
```

这就是你的公网地址。

- 关掉终端 / 电脑睡眠 / 站点进程退出 → 地址立刻失效
- 免费版域名会轮换、带宽被限速（首次访问可能慢 1–2 秒）
- 适合发给朋友临时看，不适合长期挂

> 如果这台机器就是我（DSH）在跑的这台，直接告诉我，我可以帮你把隧道重新拉起来。

---

## 方案 B：长期稳定，和朋友的页面一样放在 Render（推荐）

朋友那个 `ancient-league-render-test.onrender.com` 就是 Render。你的地址会是
`https://<你起的服务名>.onrender.com`。

### 1. 把代码传到 GitHub

1. 注册/登录 GitHub，新建仓库（Private 也可以），名字随意，例如 `chuanjun-review`
2. 把 `chuanjun-review` 文件夹里的内容全部上传（拖拽上传即可，**不要**只传 `public`）
3. 确认仓库根目录能看到 `server.js`、`package.json`、`public/`

### 2. Render 建 Web Service

1. 登录 [render.com](https://render.com) → **New → Web Service**
2. 连接刚才的 GitHub 仓库
3. 填写：

   | 项 | 值 |
   | --- | --- |
   | Runtime | Node |
   | Build Command | `npm install` |
   | Start Command | `npm start` |
   | Instance Type | Free |

4. **Environment** 里加：

   ```
   AI_API_KEY   = 你的密钥
   AI_BASE_URL  = https://api.deepseek.com/v1
   AI_MODEL     = deepseek-v4.1-flash
   ```

5. Deploy。完成后 Render 会给你 `https://chuanjun-review-xxxx.onrender.com`

### 注意

- 免费实例 **15 分钟没访问就休眠**，下次打开要等 30–60 秒冷启动（朋友的站也一样）
- 想不休眠：升级到付费实例，或换 Railway/Fly.io
- 仓库里已有 `render.yaml`，也可以在 Render 里直接用 Blueprint 一键建

---

## 方案 C：不想用 GitHub，直接传本地文件夹

### Railway（有 CLI，最适合「传文件夹」）

```bash
npm i -g @railway/cli
railway login
cd chuanjun-review
railway init
railway up          # 直接把当前目录传上去
railway domain      # 生成公网域名
```

在 Railway 的 Variables 里配 `AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL`。

### Replit

新建 Node 项目 → 上传 `chuanjun-review.zip` → 解压 → Run → 用 Webview 的公开链接。

### Vercel / Netlify

这两个默认是静态托管，要把 `server.js` 改写成 Serverless Function（`api/` 目录）才能代理
OpenDota 和模型接口。需要的话我可以直接改成 Vercel 版本。

---

## 方案 D：用自己的域名

拿到平台给的 `xxx.onrender.com` 后：

1. 买一个域名（阿里云/腾讯云/Namecheap 都行，几十块一年）
2. 在 DNS 里加一条 `CNAME`：`dota.你的域名.com → xxx.onrender.com`
3. 回到 Render → Settings → Custom Domain，填入 `dota.你的域名.com`，按提示验证
4. Render 会自动签发 HTTPS 证书（几分钟）

> 国内访问 Render 有时慢/不稳。如果主要给国内朋友看：
> - 用 Cloudflare 代理一层（域名 NS 迁到 Cloudflare，开启代理）
> - 或换香港/新加坡节点的小服务器 + 自己的域名
> - 纯展示页也可以考虑国内对象存储 + CDN（但 AI 代理仍需要一台能跑 Node 的机器）

---

## 安全提醒（公开地址必看）

- **不要把 API Key 写进服务端环境变量后公开分享地址**：当前版本没有登录和限流，任何人打开都能消耗你的额度。
  更稳的做法是：服务端不配 key，让每个使用者在页面右上角「设置」里填自己的 key（只存在他的浏览器里）。
- 如果一定要公开 + 服务端 key，至少加：访问口令、按 IP 限流、每日额度上限。需要的话我可以加。
- 上传的录像只存临时目录，但公开实例仍建议定期清理。

---

## 快速对照

| 需求 | 选哪个 | 地址形态 |
| --- | --- | --- |
| 现在发给朋友看一眼 | localhost.run 隧道 | `https://xxx.app.lhr.life` |
| 长期免费用，接受冷启动 | Render Free | `https://xxx.onrender.com` |
| 不想用 GitHub | Railway CLI | `https://xxx.up.railway.app` |
| 要自己的域名 | Render + CNAME | `https://dota.你的域名.com` |

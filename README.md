# 双人摇骰子对战

支持两部手机通过房间号或二维码加入同一房间，实时同步回合和分数。

## 本地运行

```bash
npm install
npm start
```

打开 `http://localhost:3000`。部署到 Render 时，服务会自动使用 `PORT` 环境变量。

## Render 部署

- Runtime: Node
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/healthz`
- Free plan 适合临时测试；空闲时可能休眠，首次访问需要等待唤醒。房间状态保存在内存中，服务重启后房间会清空。

创建房间后将二维码分享给另一位玩家，或分享6位房间号。
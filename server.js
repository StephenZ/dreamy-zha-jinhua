const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const QRCode = require("qrcode");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
const rooms = new Map();

app.use(express.static(path.join(__dirname, "public")));
app.get("/healthz", (_req, res) => res.json({ ok: true }));

function makeCode() {
  let code;
  do { code = String(Math.floor(100000 + Math.random() * 900000)); } while (rooms.has(code));
  return code;
}
function publicRoom(room) {
  return { code: room.code, players: room.players.map(p => ({ id: p.id, name: p.name, score: p.score, ready: true })), currentTurn: room.currentTurn, lastRoll: room.lastRoll, status: room.players.length === 2 ? "playing" : "waiting" };
}
function emitRoom(room) { io.to(room.code).emit("room:update", publicRoom(room)); }
function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  if (room) {
    room.players = room.players.filter(p => p.id !== socket.id);
    if (!room.players.length) rooms.delete(code);
    else { room.currentTurn = 0; emitRoom(room); }
  }
  socket.leave(code);
  socket.data.roomCode = null;
}
io.on("connection", socket => {
  socket.on("room:create", ({ name } = {}, reply = () => {}) => {
    leaveRoom(socket);
    const code = makeCode();
    const room = { code, players: [{ id: socket.id, name: String(name || "玩家1").slice(0, 16), score: 0 }], currentTurn: 0, lastRoll: null };
    rooms.set(code, room);
    socket.join(code); socket.data.roomCode = code;
    const origin = process.env.PUBLIC_URL || "";
    const joinUrl = origin ? origin.replace(/\/$/, "") + "/?room=" + code : "";
    QRCode.toDataURL(joinUrl || ("加入房间：" + code)).then(qr => reply({ ok: true, code, qr, joinUrl })).catch(() => reply({ ok: true, code }));
    emitRoom(room);
  });
  socket.on("room:join", ({ code, name } = {}, reply = () => {}) => {
    leaveRoom(socket);
    code = String(code || "").trim();
    const room = rooms.get(code);
    if (!room) return reply({ ok: false, error: "房间不存在或已关闭，请检查房间号。" });
    if (room.players.length >= 2) return reply({ ok: false, error: "房间已满，请让房主重新创建房间。" });
    room.players.push({ id: socket.id, name: String(name || "玩家2").slice(0, 16), score: 0 });
    socket.join(code); socket.data.roomCode = code;
    reply({ ok: true, code }); emitRoom(room);
  });
  socket.on("game:roll", reply => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return reply?.({ ok: false, error: "请先加入房间。" });
    const index = room.players.findIndex(p => p.id === socket.id);
    if (room.players.length !== 2) return reply?.({ ok: false, error: "等待另一位玩家加入。" });
    if (index !== room.currentTurn) return reply?.({ ok: false, error: "还没轮到你。" });
    const value = Math.floor(Math.random() * 6) + 1;
    room.players[index].score += value;
    room.lastRoll = { player: room.players[index].name, value };
    room.currentTurn = 1 - room.currentTurn;
    emitRoom(room); reply?.({ ok: true, value });
  });
  socket.on("game:reset", reply => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return reply?.({ ok: false });
    room.players.forEach(p => p.score = 0); room.currentTurn = 0; room.lastRoll = null;
    emitRoom(room); reply?.({ ok: true });
  });
  socket.on("disconnect", () => leaveRoom(socket));
});
server.listen(PORT, "0.0.0.0", () => console.log("Game server listening on " + PORT));

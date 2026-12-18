const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const QRCode = require("qrcode");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
const rooms = new Map();
const SUITS = ["♠", "♥", "♣", "♦"];
const SUIT_NAMES = { "♠": "黑桃", "♥": "红桃", "♣": "梅花", "♦": "方块" };
const SUIT_ORDER = { "♠": 4, "♥": 3, "♣": 2, "♦": 1 };
const LABEL = n => n === 14 ? "A" : n === 13 ? "K" : n === 12 ? "Q" : n === 11 ? "J" : String(n);
const cardText = c => SUIT_NAMES[c.suit] + LABEL(c.rank);

app.use(express.static(path.join(__dirname, "public")));
app.get("/healthz", (_req, res) => res.json({ ok: true, app: "dreamy-zha-jinhua" }));

function makeCode() {
  let code;
  do { code = String(crypto.randomInt(100000, 1000000)); } while (rooms.has(code));
  return code;
}
function makeDeck() {
  const deck = [];
  for (const suit of SUITS) for (let rank = 2; rank <= 14; rank++) deck.push({ suit, rank });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
function compareVectors(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}
function evaluate(cards) {
  const ranks = cards.map(c => c.rank).sort((a, b) => b - a);
  const sameSuit = cards.every(c => c.suit === cards[0].suit);
  const counts = new Map();
  for (const r of ranks) counts.set(r, (counts.get(r) || 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const unique = [...new Set(ranks)].sort((a, b) => b - a);
  let straightHigh = 0;
  if (unique.length === 3) {
    if (unique[0] - unique[2] === 2) straightHigh = unique[0];
    else if (unique[0] === 14 && unique[1] === 3 && unique[2] === 2) straightHigh = 3;
  }
  if (groups[0][1] === 3) return { category: 6, type: "豹子", tie: [groups[0][0]], ranks };
  if (sameSuit && straightHigh) return { category: 5, type: "同花顺", tie: [straightHigh], ranks };
  if (sameSuit) return { category: 4, type: "同花", tie: ranks };
  if (straightHigh) return { category: 3, type: "顺子", tie: [straightHigh], ranks };
  if (groups[0][1] === 2) return { category: 2, type: "对子", tie: [groups[0][0], groups[1][0]], ranks };
  return { category: 1, type: "单张", tie: ranks };
}
function compareHands(a, b) {
  if (a.category !== b.category) return Math.sign(a.category - b.category);
  return compareVectors(a.tie, b.tie);
}
function bestPhantom(privateCard, publicCard) {
  let best = null;
  for (const suit of SUITS) {
    for (let rank = 2; rank <= 14; rank++) {
      const candidate = { suit, rank };
      if ((candidate.suit === privateCard.suit && candidate.rank === privateCard.rank) ||
          (candidate.suit === publicCard.suit && candidate.rank === publicCard.rank)) continue;
      const cards = [privateCard, publicCard, candidate];
      const result = evaluate(cards);
      const order = [result.category, ...result.tie];
      if (!best || compareVectors(order, best.order) > 0 ||
          (compareVectors(order, best.order) === 0 &&
           (candidate.rank > best.phantom.rank ||
            (candidate.rank === best.phantom.rank && SUIT_ORDER[candidate.suit] > SUIT_ORDER[best.phantom.suit])))) {
        best = { phantom: candidate, cards, result, order };
      }
    }
  }
  return best;
}
function safeHand(hand) {
  return {
    privateCard: hand.privateCard,
    phantom: hand.phantom,
    cards: hand.cards,
    type: hand.result.type,
    category: hand.result.category,
    tie: hand.result.tie
  };
}
function publicRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    players: room.players.map(p => ({
      id: p.id, name: p.name, connected: p.connected,
      declaredCups: p.declaredCups, opened: room.opened.includes(p.id)
    })),
    phase: room.phase,
    round: room.round,
    dealerId: room.dealerId,
    dealerName: room.players.find(p => p.id === room.dealerId)?.name || "",
    publicCard: room.publicCard,
    declareIndex: room.declareIndex,
    opened: room.opened,
    dealerWins: room.dealerWins,
    dealerLosses: room.dealerLosses,
    lastResult: room.lastResult,
    outcome: room.outcome,
    nextDealerId: room.nextDealerId,
    minOpenings: room.players.length >= 5 ? 2 : 0,
    passPossible: room.players.length >= 5,
    message: room.message
  };
}
function emitRoom(room) { io.to(room.code).emit("room:update", publicRoom(room)); }
function getPlayer(room, socket) { return room && room.players.find(p => p.id === socket.data.playerId && p.token === socket.data.playerToken); }
function ack(reply, value) { if (typeof reply === "function") reply(value); }
function assignSocket(socket, room, player) {
  socket.join(room.code);
  socket.data.roomCode = room.code;
  socket.data.playerId = player.id;
  socket.data.playerToken = player.token;
  player.connected = true;
  player.socketId = socket.id;
}
function sendOwnHand(socket, room, player) {
  const hand = room.hands[player.id];
  if (hand) socket.emit("game:private", safeHand(hand));
}
function beginRound(room) {
  const deck = makeDeck();
  room.round += 1;
  room.publicCard = deck.pop();
  room.hands = {};
  for (const player of room.players) {
    const privateCard = deck.pop();
    const best = bestPhantom(privateCard, room.publicCard);
    room.hands[player.id] = { privateCard, phantom: best.phantom, cards: best.cards, result: best.result };
    player.declaredCups = null;
  }
  room.opened = [];
  room.dealerWins = 0;
  room.dealerLosses = 0;
  room.declareIndex = 0;
  room.lastResult = null;
  room.outcome = null;
  room.nextDealerId = null;
  room.message = "已发牌，请玩家依次申报杯数。";
  room.phase = "declaring";
}
function nextUnopenedPlayers(room) {
  return room.players.filter(p => p.id !== room.dealerId && !room.opened.includes(p.id));
}
function finishRound(room, passed) {
  room.phase = "round-complete";
  if (passed) {
    const dealerIndex = room.players.findIndex(p => p.id === room.dealerId);
    const next = room.players[(dealerIndex + 1) % room.players.length];
    room.nextDealerId = next.id;
    room.outcome = "passed";
    room.message = "庄家赢够四家，成功过庄！下一任庄家：" + next.name;
  } else {
    room.nextDealerId = room.dealerId;
    room.outcome = "held";
    room.message = "本局未能过庄，下一局仍由原庄家坐庄。";
  }
}
function startNextRound(room) {
  if (room.outcome === "passed") room.dealerId = room.nextDealerId;
  beginRound(room);
}
function leaveSocket(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  if (room) {
    const p = getPlayer(room, socket);
    if (p) {
      p.connected = false;
      p.socketId = null;
      room.message = p.name + " 暂时断开连接，保留座位等待重连。";
      emitRoom(room);
    }
  }
  socket.leave(code);
  socket.data.roomCode = null;
}

io.on("connection", socket => {
  socket.on("room:create", async ({ name } = {}, reply) => {
    leaveSocket(socket);
    const code = makeCode();
    const player = { id: crypto.randomUUID(), token: crypto.randomBytes(24).toString("hex"), name: String(name || "玩家1").trim().slice(0, 16) || "玩家1", connected: true, socketId: socket.id, declaredCups: null };
    const room = {
      code, hostId: player.id, players: [player], dealerId: player.id,
      phase: "waiting", round: 0, publicCard: null, hands: {}, opened: [],
      dealerWins: 0, dealerLosses: 0, declareIndex: 0, lastResult: null,
      outcome: null, nextDealerId: null, message: "等待其他玩家扫码或输入房间号加入。"
    };
    rooms.set(code, room);
    assignSocket(socket, room, player);
    const proto = (socket.handshake.headers["x-forwarded-proto"] || "https").split(",")[0];
    const origin = process.env.PUBLIC_URL || (socket.handshake.headers.host ? proto + "://" + socket.handshake.headers.host : "");
    const joinUrl = origin ? origin.replace(/\/$/, "") + "/?room=" + code : "";
    let qr = null;
    if (joinUrl) { try { qr = await QRCode.toDataURL(joinUrl, { width: 280, margin: 2 }); } catch (_) {} }
    ack(reply, { ok: true, code, joinUrl, qr, playerId: player.id, token: player.token });
    emitRoom(room);
  });

  socket.on("room:join", ({ code, name } = {}, reply) => {
    leaveSocket(socket);
    const room = rooms.get(String(code || "").trim());
    if (!room) return ack(reply, { ok: false, error: "房间不存在或已关闭，请检查房间号。" });
    if (room.phase !== "waiting") return ack(reply, { ok: false, error: "游戏已经开始，不能中途加入。" });
    if (room.players.length >= 6) return ack(reply, { ok: false, error: "房间最多支持6名玩家。" });
    const player = { id: crypto.randomUUID(), token: crypto.randomBytes(24).toString("hex"), name: String(name || ("玩家" + (room.players.length + 1))).trim().slice(0, 16) || "玩家", connected: true, socketId: socket.id, declaredCups: null };
    room.players.push(player);
    assignSocket(socket, room, player);
    ack(reply, { ok: true, code: room.code, playerId: player.id, token: player.token });
    room.message = player.name + " 加入了房间。";
    emitRoom(room);
  });

  socket.on("room:rejoin", ({ code, playerId, token } = {}, reply) => {
    const room = rooms.get(String(code || ""));
    const player = room && room.players.find(p => p.id === playerId && p.token === token);
    if (!player) return ack(reply, { ok: false, error: "无法恢复座位，请重新加入房间。" });
    assignSocket(socket, room, player);
    ack(reply, { ok: true, code: room.code, playerId: player.id });
    sendOwnHand(socket, room, player);
    emitRoom(room);
  });

  socket.on("game:start", (reply) => {
    const room = rooms.get(socket.data.roomCode);
    const player = getPlayer(room, socket);
    if (!room || !player) return ack(reply, { ok: false, error: "请先加入房间。" });
    if (player.id !== room.hostId) return ack(reply, { ok: false, error: "只有房主可以开始游戏。" });
    if (room.phase !== "waiting") return ack(reply, { ok: false, error: "游戏已经开始。" });
    if (room.players.length < 2) return ack(reply, { ok: false, error: "至少需要2名玩家。" });
    if (room.players.some(p => !p.connected)) return ack(reply, { ok: false, error: "有玩家已断线，请等待其重连或重新创建房间。" });
    room.dealerId = room.players[0].id;
    beginRound(room);
    for (const p of room.players) {
      const s = io.sockets.sockets.get(p.socketId);
      if (s) sendOwnHand(s, room, p);
    }
    emitRoom(room);
    ack(reply, { ok: true });
  });

  socket.on("game:private", reply => {
    const room = rooms.get(socket.data.roomCode);
    const player = getPlayer(room, socket);
    if (!room || !player) return ack(reply, { ok: false, error: "玩家身份无效。" });
    sendOwnHand(socket, room, player);
    ack(reply, { ok: true });
  });

  socket.on("game:declare", ({ cups } = {}, reply) => {
    const room = rooms.get(socket.data.roomCode);
    const player = getPlayer(room, socket);
    if (!room || !player) return ack(reply, { ok: false, error: "玩家身份无效。" });
    if (room.phase !== "declaring") return ack(reply, { ok: false, error: "当前不是申报阶段。" });
    if (![0.5, 1, 1.5, 2].includes(Number(cups))) return ack(reply, { ok: false, error: "请选择半杯至两杯。" });
    const expected = room.players.filter(p => p.id !== room.dealerId)[room.declareIndex];
    if (!expected || expected.id !== player.id) return ack(reply, { ok: false, error: "还没轮到你申报。" });
    player.declaredCups = Number(cups);
    room.declareIndex += 1;
    const remaining = room.players.filter(p => p.id !== room.dealerId).length;
    if (room.declareIndex >= remaining) {
      room.phase = "opening";
      room.message = "所有玩家已申报，庄家可以选择开牌对象。";
    } else {
      const next = room.players.filter(p => p.id !== room.dealerId)[room.declareIndex];
      room.message = "请 " + next.name + " 申报杯数。";
    }
    emitRoom(room);
    ack(reply, { ok: true });
  });

  socket.on("game:open", ({ targetId } = {}, reply) => {
    const room = rooms.get(socket.data.roomCode);
    const dealer = getPlayer(room, socket);
    if (!room || !dealer) return ack(reply, { ok: false, error: "玩家身份无效。" });
    if (dealer.id !== room.dealerId) return ack(reply, { ok: false, error: "只有庄家可以开牌。" });
    if (room.phase !== "opening") return ack(reply, { ok: false, error: "当前还不能开牌。" });
    const target = room.players.find(p => p.id === targetId);
    if (!target || target.id === room.dealerId || room.opened.includes(target.id)) return ack(reply, { ok: false, error: "请选择一名尚未开牌的玩家。" });
    const dealerHand = room.hands[dealer.id];
    const targetHand = room.hands[target.id];
    const comparison = compareHands(dealerHand.result, targetHand.result);
    const dealerWon = comparison >= 0;
    room.opened.push(target.id);
    if (dealerWon) room.dealerWins += 1; else room.dealerLosses += 1;
    const cups = target.declaredCups;
    room.lastResult = {
      dealerId: dealer.id, dealerName: dealer.name,
      targetId: target.id, targetName: target.name,
      dealerHand: safeHand(dealerHand), targetHand: safeHand(targetHand),
      winnerId: dealerWon ? dealer.id : target.id,
      winnerName: dealerWon ? dealer.name : target.name,
      dealerWon, tie: comparison === 0, cups,
      settlement: dealerWon ? target.name + " 记录 " + cups + " 杯" : dealer.name + " 记录 " + cups + " 杯"
    };
    room.message = dealerWon ? "庄家赢下 " + target.name + "！" : "庄家输给 " + target.name + "。";
    const minOpenings = room.players.length >= 5 ? 2 : 0;
    if (room.dealerWins >= 4 && room.opened.length >= minOpenings) {
      finishRound(room, true);
    } else if (nextUnopenedPlayers(room).length === 0) {
      finishRound(room, false);
    }
    emitRoom(room);
    ack(reply, { ok: true, result: room.lastResult, outcome: room.outcome });
  });

  socket.on("game:next-round", reply => {
    const room = rooms.get(socket.data.roomCode);
    const player = getPlayer(room, socket);
    if (!room || !player) return ack(reply, { ok: false, error: "玩家身份无效。" });
    if (player.id !== room.hostId) return ack(reply, { ok: false, error: "只有房主可以开始下一局。" });
    if (room.phase !== "round-complete") return ack(reply, { ok: false, error: "本局尚未结束。" });
    if (room.players.length < 2) return ack(reply, { ok: false, error: "玩家人数不足。" });
    if (room.players.some(p => !p.connected)) return ack(reply, { ok: false, error: "请等待所有玩家重新连接。" });
    startNextRound(room);
    for (const p of room.players) {
      const s = io.sockets.sockets.get(p.socketId);
      if (s) sendOwnHand(s, room, p);
    }
    emitRoom(room);
    ack(reply, { ok: true });
  });

  socket.on("disconnect", () => leaveSocket(socket));
});

server.listen(PORT, "0.0.0.0", () => console.log("梦幻炸金花 server listening on " + PORT));

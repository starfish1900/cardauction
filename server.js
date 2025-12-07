const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const GameRoom = require('./game');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static('public'));

// --- GLOBAL STATE ---
const games = new Map();        // Map<roomId, GameRoom>
const socketToRoom = new Map(); // Map<socketId, roomId>
const cleanupTimers = new Map();// Map<roomId, TimeoutID>

const CLEANUP_DELAY_MS = 10 * 60 * 1000; // 10 Minutes before deleting empty room

io.on('connection', (socket) => {
    
    // 1. LOBBY: Send list of games immediately
    socket.emit('lobby_update', getLobbyList());

    // 2. CREATE GAME
    socket.on('create_game', (playerName) => {
        const roomId = uuidv4().slice(0, 8); // Short ID for readability
        const newGame = new GameRoom(roomId);
        
        // Auto-join as P1
        const p1Token = uuidv4();
        newGame.players.p1 = { 
            token: p1Token, 
            socketId: socket.id, 
            hand: [], 
            name: playerName || 'Player 1' 
        };
        
        games.set(roomId, newGame);
        joinSocketToRoom(socket, roomId);

        // Notify client they are in
        socket.emit('init_game', {
            role: 'p1',
            token: p1Token,
            gameState: newGame.getPlayerState('p1')
        });
        
        // Update Lobby for everyone else
        io.emit('lobby_update', getLobbyList());
    });

    // 3. JOIN GAME (Player or Spectator)
    socket.on('join_game', ({ roomId, token, playerName }) => {
        const game = games.get(roomId);
        
        if (!game) {
            socket.emit('error_message', "Game not found (might have been closed due to inactivity).");
            return;
        }

        // STOP CLEANUP: A user is active in this room
        if (cleanupTimers.has(roomId)) {
            console.log(`[Lobby] Aborting cleanup for room ${roomId}`);
            clearTimeout(cleanupTimers.get(roomId));
            cleanupTimers.delete(roomId);
        }

        // Attempt join / Reconnect
        const result = game.join(socket.id, token);
        
        // Update Name if P2 joined newly
        if (result.role === 'p2' && !token && playerName) {
            game.players.p2.name = playerName;
        }

        joinSocketToRoom(socket, roomId);

        socket.emit('init_game', {
            role: result.role,
            token: result.token,
            gameState: game.getPlayerState(result.role)
        });

        broadcastGameUpdate(roomId);
        io.emit('lobby_update', getLobbyList()); // Status might change to PLAYING
    });

    // 4. DISCONNECT / LEAVE with Cleanup Logic
    socket.on('disconnect', () => {
        const roomId = socketToRoom.get(socket.id);
        if (roomId) {
            const game = games.get(roomId);
            if (game) {
                // 1. Mark specific player as offline
                if (game.players.p1 && game.players.p1.socketId === socket.id) {
                    game.players.p1.socketId = null; 
                }
                else if (game.players.p2 && game.players.p2.socketId === socket.id) {
                    game.players.p2.socketId = null;
                }
                
                // 2. Remove from spectators
                const specIdx = game.spectators.indexOf(socket.id);
                if (specIdx !== -1) game.spectators.splice(specIdx, 1);
                
                // 3. CHECK FOR ABANDONMENT
                // If both P1 and P2 are offline (or unassigned) AND no spectators, start cleanup
                const p1Offline = !game.players.p1 || !game.players.p1.socketId;
                const p2Offline = !game.players.p2 || !game.players.p2.socketId;
                const noSpectators = game.spectators.length === 0;

                if (p1Offline && p2Offline && noSpectators) {
                    console.log(`[Lobby] Room ${roomId} is empty. Scheduling deletion in ${CLEANUP_DELAY_MS / 60000} mins.`);
                    
                    const timerId = setTimeout(() => {
                        console.log(`[Lobby] Deleting room ${roomId} due to inactivity.`);
                        games.delete(roomId);
                        cleanupTimers.delete(roomId);
                        io.emit('lobby_update', getLobbyList());
                    }, CLEANUP_DELAY_MS);
                    
                    cleanupTimers.set(roomId, timerId);
                }
            }
            socketToRoom.delete(socket.id);
        }
    });

    // --- GAME MOVE HANDLERS (Routed by Room ID) ---

    socket.on('p2_action_swap', (data) => {
        const game = getGameBySocket(socket.id);
        if (!game) return;
        
        if (data.skip) game.skipP2Swap();
        else {
            const res = game.performP2Swap(data.handCardId, data.tableCardId);
            if (!res.success) return socket.emit('error_message', res.error);
        }
        broadcastGameUpdate(game.roomId);
    });

    socket.on('p1_action_first_bid', (data) => {
        const game = getGameBySocket(socket.id);
        if (!game) return;

        const res = game.performP1FirstMove(data);
        if (res.success) broadcastGameUpdate(game.roomId);
        else socket.emit('error_message', res.error);
    });

    socket.on('play_move', (data) => {
        const game = getGameBySocket(socket.id);
        if (!game) return;

        const role = getRoleInGame(game, socket.id);
        if (role === 'spectator') return; // Spectators can't play

        const res = game.performRegularMove(role, data);
        if (res.success) broadcastGameUpdate(game.roomId);
        else socket.emit('error_message', res.error);
    });
});

// --- HELPERS ---

function getLobbyList() {
    const list = [];
    for (const game of games.values()) {
        list.push(game.getLobbyMetadata());
    }
    return list;
}

function joinSocketToRoom(socket, roomId) {
    socketToRoom.set(socket.id, roomId);
    socket.join(roomId);
}

function getGameBySocket(socketId) {
    const roomId = socketToRoom.get(socketId);
    return games.get(roomId);
}

function getRoleInGame(game, socketId) {
    if (game.players.p1 && game.players.p1.socketId === socketId) return 'p1';
    if (game.players.p2 && game.players.p2.socketId === socketId) return 'p2';
    return 'spectator';
}

function broadcastGameUpdate(roomId) {
    const game = games.get(roomId);
    if (!game) return;

    if (game.players.p1?.socketId) {
        io.to(game.players.p1.socketId).emit('game_update', game.getPlayerState('p1'));
    }
    if (game.players.p2?.socketId) {
        io.to(game.players.p2.socketId).emit('game_update', game.getPlayerState('p2'));
    }
    // Broadcast to Spectators
    game.spectators.forEach(specId => {
        io.to(specId).emit('game_update', game.getPublicState());
    });
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`CardAuction Server running on port ${PORT}`);
});
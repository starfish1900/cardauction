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
const games = new Map(); // Map<roomId, GameRoom>
const socketToRoom = new Map(); // Map<socketId, roomId>

io.on('connection', (socket) => {
    
    // 1. LOBBY: Send list of games immediately
    socket.emit('lobby_update', getLobbyList());

    // 2. CREATE GAME
    socket.on('create_game', (playerName) => {
        const roomId = uuidv4().slice(0, 8); // Short ID
        const newGame = new GameRoom(roomId);
        
        // Auto-join as P1
        const p1Token = uuidv4();
        newGame.players.p1 = { token: p1Token, socketId: socket.id, hand: [], name: playerName || 'Player 1' };
        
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
            socket.emit('error_message', "Game not found.");
            return;
        }

        // Attempt join
        // If token provided, it checks for reconnect. If no token, tries to seat as P2.
        // If P2 full, becomes spectator.
        
        // We need to inject the Name if it's a new join
        if (!token && !game.players.p2 && game.players.p1) {
             // Logic inside game.js 'join' usually handles raw logic, 
             // but we need to pass the name. Let's modify game.js join logic slightly 
             // OR just manually set the name after joining.
             // For simplicity, we rely on game.join, then update name if needed.
        }

        const result = game.join(socket.id, token);
        
        // Update Name if P2 joined newly
        if(result.role === 'p2' && !token && playerName) {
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

    // 4. LEAVE / DISCONNECT
    socket.on('disconnect', () => {
        const roomId = socketToRoom.get(socket.id);
        if (roomId) {
            const game = games.get(roomId);
            if (game) {
                // Remove from spectator list
                const specIdx = game.spectators.indexOf(socket.id);
                if (specIdx !== -1) game.spectators.splice(specIdx, 1);
                
                // If game is empty (no players connected), maybe delete it?
                // For now, we keep it alive for reconnection.
                // But we should broadcast that a player disconnected if we want 'presence'.
            }
            socketToRoom.delete(socket.id);
        }
    });

    // --- GAME MOVE HANDLERS (Now routed by Room ID) ---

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
        if (role === 'spectator') return;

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
    // Spectators
    game.spectators.forEach(specId => {
        io.to(specId).emit('game_update', game.getPublicState());
    });
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
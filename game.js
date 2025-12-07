const { v4: uuidv4 } = require('uuid');

const SUITS = ['Stars', 'Diamonds', 'Clubs', 'Hearts', 'Spades'];

class GameRoom {
    constructor(roomId) {
        this.roomId = roomId;
        this.players = { p1: null, p2: null };
        this.spectators = [];
        
        this.doubleDeck = [];
        this.tableCards = []; 
        this.history = [];    
        this.turnIndex = 0;   // 0=P1, 1=P2
        this.phase = 'WAITING'; 
        this.winner = null;
        
        this.generateDoubleDeck();
    }

    // --- SETUP & UTILS (From Phase 1) ---
    generateDoubleDeck() {
        this.doubleDeck = [];
        for (let d = 0; d < 2; d++) {
            SUITS.forEach(suit => {
                for (let r = 0; r <= 9; r++) {
                    this.doubleDeck.push({ id: uuidv4(), type: 'digit', val: r, suit: suit });
                }
                for (let a = 0; a < 2; a++) {
                    this.doubleDeck.push({ id: uuidv4(), type: 'action', val: null, suit: suit });
                }
            });
        }
        this.shuffle(this.doubleDeck);
    }

    shuffle(array) {
        for (let i = array.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [array[i], array[j]] = [array[j], array[i]];
        }
    }

    join(socketId, token = null) {
        let playerToken = token || uuidv4();
        let role = 'spectator';

        if (this.players.p1 && this.players.p1.token === playerToken) {
            this.players.p1.socketId = socketId;
            return { role: 'p1', token: playerToken, state: this.getPublicState() };
        }
        if (this.players.p2 && this.players.p2.token === playerToken) {
            this.players.p2.socketId = socketId;
            return { role: 'p2', token: playerToken, state: this.getPublicState() };
        }

        if (!this.players.p1) {
            this.players.p1 = { token: playerToken, socketId, hand: [], name: 'Player 1' };
            role = 'p1';
        } else if (!this.players.p2) {
            this.players.p2 = { token: playerToken, socketId, hand: [], name: 'Player 2' };
            role = 'p2';
            this.startGame(); 
        } else {
            if (!this.spectators.includes(socketId)) this.spectators.push(socketId);
        }

        return { role, token: playerToken, state: this.getPublicState() };
    }

    startGame() {
        this.phase = 'P2_SWAP';
        this.turnIndex = 1; // P2 starts interaction

        // 1. Initial Sequence (2 Digits)
        const startCards = [];
        while(startCards.length < 2) {
            const card = this.doubleDeck.shift();
            if(card.type === 'digit') startCards.push(card);
            else this.doubleDeck.push(card); 
        }
        
        this.history.push({
            actionCol1: null,
            tens: startCards[0].val,
            units: startCards[1].val,
            actionCol4: null,
            value: (startCards[0].val * 10) + startCards[1].val
        });

        // 2. Deal Hands (13 each)
        for(let i=0; i<13; i++) {
            this.players.p1.hand.push(this.doubleDeck.shift());
            this.players.p2.hand.push(this.doubleDeck.shift());
        }

        // 3. Deal Table (17 cards)
        for(let i=0; i<17; i++) {
            this.tableCards.push(this.doubleDeck.shift());
        }
    }

    // --- PHASE 2: GAMEPLAY LOGIC ---

    // P2 Optional Exchange
    performP2Swap(handCardId, tableCardId) {
        if (this.phase !== 'P2_SWAP') return { success: false, error: 'Wrong phase' };
        
        const p2 = this.players.p2;
        const handIndex = p2.hand.findIndex(c => c.id === handCardId);
        const tableIndex = this.tableCards.findIndex(c => c.id === tableCardId);

        if (handIndex === -1 || tableIndex === -1) return { success: false, error: 'Cards not found' };

        // Swap
        const temp = p2.hand[handIndex];
        p2.hand[handIndex] = this.tableCards[tableIndex];
        this.tableCards[tableIndex] = temp;

        this.endP2Swap();
        return { success: true };
    }

    skipP2Swap() {
        if (this.phase !== 'P2_SWAP') return;
        this.endP2Swap();
    }

    endP2Swap() {
        this.phase = 'P1_FIRST_BID';
        this.turnIndex = 0; // Hand over to P1
    }

    // P1 Special First Move
    performP1FirstMove(moveData) {
        if (this.phase !== 'P1_FIRST_BID') return { success: false, error: 'Wrong phase' };

        const { usedTableCardId, usedHandCardIds, drawCardId, bidDetails } = moveData;
        
        // 1. Validate card existence
        const tableCardIndex = this.tableCards.findIndex(c => c.id === usedTableCardId);
        if (tableCardIndex === -1) return { success: false, error: 'Table card not found' };
        
        const tableCard = this.tableCards[tableCardIndex];
        
        // 2. Validate Composition Rules (Rule 6.2)
        // If Table Card is Action -> Must use 2 Digits from Hand
        // If Table Card is Digit -> Must use 1 Digit from Hand
        const handCards = [];
        for (let id of usedHandCardIds) {
            const c = this.players.p1.hand.find(h => h.id === id);
            if (!c) return { success: false, error: 'Hand card not found' };
            handCards.push(c);
        }

        if (tableCard.type === 'action') {
            if (handCards.length !== 2 || handCards.some(c => c.type !== 'digit')) {
                return { success: false, error: 'If picking Action from table, must play 2 Digits from hand.' };
            }
        } else { // Table card is Digit
            if (handCards.length !== 1 || handCards[0].type !== 'digit') {
                return { success: false, error: 'If picking Digit from table, must play 1 Digit from hand.' };
            }
        }

        // 3. Validate Math
        if (!this.isValidBid(bidDetails)) {
            return { success: false, error: 'Invalid Bid Math' };
        }

        // 4. Execute Move
        // Remove used table card
        this.tableCards.splice(tableCardIndex, 1);
        // Remove used hand cards
        this.players.p1.hand = this.players.p1.hand.filter(c => !usedHandCardIds.includes(c.id));

        // Update History
        this.history.push({
            actionCol1: bidDetails.actionCol === 1 ? true : null,
            tens: bidDetails.tens,
            units: bidDetails.units,
            actionCol4: bidDetails.actionCol === 4 ? true : null,
            value: (bidDetails.tens * 10) + bidDetails.units
        });

        // 5. Mandatory Draw (Rule 10)
        // Note: The table has already shrunk by 1 (the card used). 
        // Now P1 draws ANOTHER card (drawCardId) to put in hand.
        if (!this.handleDraw(this.players.p1, drawCardId)) {
            return { success: false, error: 'Invalid Draw Card' };
        }

        this.phase = 'REGULAR_TURN';
        this.turnIndex = 1; // Switch to P2
        return { success: true };
    }

    // Regular Move (P1 or P2)
    performRegularMove(playerRole, moveData) {
        if (this.phase !== 'REGULAR_TURN') return { success: false, error: 'Wrong phase' };
        if ((playerRole === 'p1' && this.turnIndex !== 0) || (playerRole === 'p2' && this.turnIndex !== 1)) {
            return { success: false, error: 'Not your turn' };
        }

        const player = this.players[playerRole];
        const { playedCardIds, drawCardId, bidDetails } = moveData; // playedCardIds includes action and digits

        // 1. Validate Ownership
        const playedCards = [];
        for (let id of playedCardIds) {
            const c = player.hand.find(h => h.id === id);
            if (!c) return { success: false, error: 'Card not in hand' };
            playedCards.push(c);
        }

        // 2. Validate Composition (2 Digits + Optional Action)
        const digits = playedCards.filter(c => c.type === 'digit');
        const actions = playedCards.filter(c => c.type === 'action');
        
        if (digits.length !== 2) return { success: false, error: 'Must play exactly 2 digit cards' };
        if (actions.length > 1) return { success: false, error: 'Cannot play more than 1 action card' };

        // 3. Validate Math
        if (!this.isValidBid(bidDetails)) {
            return { success: false, error: 'Invalid Bid Math' };
        }

        // 4. Execute
        player.hand = player.hand.filter(c => !playedCardIds.includes(c.id));
        
        this.history.push({
            actionCol1: bidDetails.actionCol === 1 ? true : null,
            tens: bidDetails.tens,
            units: bidDetails.units,
            actionCol4: bidDetails.actionCol === 4 ? true : null,
            value: (bidDetails.tens * 10) + bidDetails.units
        });

        // 5. Draw
        if (this.tableCards.length > 0) {
            if (!drawCardId) return { success: false, error: 'Must draw a card from table' };
            if (!this.handleDraw(player, drawCardId)) return { success: false, error: 'Invalid Draw Card' };
        }

        // Check Winner (Simple check: if current player has cards left, game continues)
        // Real win condition check happens at START of turn (can I move?), 
        // but prompt says "Last player to make a successful bid wins".
        // If I just made a move, I haven't lost yet. 
        // Logic: Switch turn. If NEXT player has no valid moves, I win. 
        
        this.turnIndex = this.turnIndex === 0 ? 1 : 0;
        return { success: true };
    }

    handleDraw(player, drawCardId) {
        const idx = this.tableCards.findIndex(c => c.id === drawCardId);
        if (idx === -1) return false;
        player.hand.push(this.tableCards[idx]);
        this.tableCards.splice(idx, 1);
        return true;
    }

    // --- MATH VALIDATOR ---
    isValidBid(bidDetails) {
        const { tens, units, actionCol } = bidDetails; // actionCol is 1, 4, or null
        const lastRow = this.history[this.history.length - 1];
        
        let base = lastRow.value;

        // Apply Action Modifiers to the BASE (Previous Bid)
        if (actionCol === 1) {
            base = (base + 10) % 100;
        } else if (actionCol === 4) {
            base = (base - 10 + 100) % 100; // Handle negative modulo
        }

        const newValue = (tens * 10) + units;
        
        // Calculate diff
        const diff = (newValue - base + 100) % 100;

        // Valid if +1 to +10
        return (diff >= 1 && diff <= 10);
    }

    // Helper functions for state
    getPublicState() {
        return {
            phase: this.phase,
            turnIndex: this.turnIndex,
            history: this.history,
            tableCards: this.tableCards,
            winner: this.winner,
            players: {
                p1: { name: 'Player 1', cardCount: this.players.p1 ? this.players.p1.hand.length : 0 },
                p2: { name: 'Player 2', cardCount: this.players.p2 ? this.players.p2.hand.length : 0 }
            }
        };
    }

    getPlayerState(role) {
        const publicState = this.getPublicState();
        if (role === 'p1' && this.players.p1) return { ...publicState, myHand: this.players.p1.hand, myRole: 'p1' };
        if (role === 'p2' && this.players.p2) return { ...publicState, myHand: this.players.p2.hand, myRole: 'p2' };
        return { ...publicState, myHand: [], myRole: 'spectator' };
    }
	
	// NEW: Returns summary for the Lobby List
    getLobbyMetadata() {
        return {
            roomId: this.roomId,
            p1Name: this.players.p1 ? this.players.p1.name : 'Open',
            p2Name: this.players.p2 ? this.players.p2.name : 'Open',
            status: this.phase === 'WAITING' || !this.players.p2 ? 'WAITING' : 'PLAYING',
            spectatorCount: this.spectators.length,
            turnIndex: this.turnIndex,
            phase: this.phase
        };
    }
}

module.exports = GameRoom;
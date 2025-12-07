const { v4: uuidv4 } = require('uuid');

// --- CONSTANTS ---
// Suits must match keys in client.js SUIT_CONFIG
const SUITS = ['Stars', 'Diamonds', 'Clubs', 'Hearts', 'Spades'];

class GameRoom {
    constructor(roomId) {
        this.roomId = roomId;
        this.players = {
            p1: null, // { token, socketId, hand, name }
            p2: null
        };
        this.spectators = []; // Array of socketIds
        
        // Game State
        this.doubleDeck = [];
        this.tableCards = []; // The 17 cards
        this.history = [];    // The vertical bid sequence
        this.turnIndex = 0;   // 0 for P1, 1 for P2
        this.phase = 'WAITING'; // WAITING, P2_SWAP, P1_FIRST_BID, REGULAR_TURN, GAME_OVER
        
        this.winner = null;
        this.winReason = null;
        
        // Initialize
        this.generateDoubleDeck();
    }

    // --- SETUP & UTILS ---

    generateDoubleDeck() {
        this.doubleDeck = [];
        // Create 2 identical 60-card decks and merge them
        for (let d = 0; d < 2; d++) {
            SUITS.forEach(suit => {
                // 10 Digit cards (0-9)
                for (let r = 0; r <= 9; r++) {
                    this.doubleDeck.push({
                        id: uuidv4(),
                        type: 'digit',
                        val: r,
                        suit: suit,
                        deckIndex: d 
                    });
                }
                // 2 Action cards
                for (let a = 0; a < 2; a++) {
                    this.doubleDeck.push({
                        id: uuidv4(),
                        type: 'action',
                        val: null, // Generic action
                        suit: suit,
                        deckIndex: d
                    });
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

    // Join / Reconnect Logic
    join(socketId, token = null) {
        let playerToken = token || uuidv4();
        let role = 'spectator';

        // 1. Reconnection Check
        if (this.players.p1 && this.players.p1.token === playerToken) {
            this.players.p1.socketId = socketId;
            return { role: 'p1', token: playerToken, state: this.getPublicState() };
        }
        if (this.players.p2 && this.players.p2.token === playerToken) {
            this.players.p2.socketId = socketId;
            return { role: 'p2', token: playerToken, state: this.getPublicState() };
        }

        // 2. New Player Seating
        if (!this.players.p1) {
            this.players.p1 = { token: playerToken, socketId, hand: [], name: 'Player 1' };
            role = 'p1';
        } else if (!this.players.p2) {
            this.players.p2 = { token: playerToken, socketId, hand: [], name: 'Player 2' };
            role = 'p2';
            // Start game logic if both seated
            this.startGame(); 
        } else {
            // Room full, add to spectators
            if (!this.spectators.includes(socketId)) {
                this.spectators.push(socketId);
            }
        }

        return { role, token: playerToken, state: this.getPublicState() };
    }

    startGame() {
        this.phase = 'P2_SWAP';
        this.turnIndex = 1; // P2 starts with the swap option

        // 1. Initial Sequence: 2 random digit cards from deck
        const startCards = [];
        while(startCards.length < 2) {
            const card = this.doubleDeck.shift(); 
            if(card.type === 'digit') {
                startCards.push(card);
            } else {
                this.doubleDeck.push(card); // Return action cards to bottom
            }
        }

        const startTens = startCards[0].val;
        const startUnits = startCards[1].val;
        
        this.history.push({
            actionCol1: null,
            tens: startTens,
            units: startUnits,
            actionCol4: null,
            value: (startTens * 10) + startUnits
        });

        // 2. Deal 13 cards to each player
        for(let i=0; i<13; i++) {
            this.players.p1.hand.push(this.doubleDeck.shift());
            this.players.p2.hand.push(this.doubleDeck.shift());
        }

        // 3. Deal 17 cards to Table
        for(let i=0; i<17; i++) {
            this.tableCards.push(this.doubleDeck.shift());
        }
    }

    // --- GAMEPLAY HANDLERS ---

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
            return { success: false, error: 'Invalid Bid Math (Must be +1 to +10)' };
        }

        // 4. Execute Move
        this.tableCards.splice(tableCardIndex, 1); // Remove used table card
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
        if (!this.handleDraw(this.players.p1, drawCardId)) {
            return { success: false, error: 'Invalid Draw Card' };
        }

        this.phase = 'REGULAR_TURN';
        this.turnIndex = 1; // Switch to P2
        
        // Check if P2 is immediately defeated
        this.checkWinCondition();

        return { success: true };
    }

    // Regular Move (P1 or P2)
    performRegularMove(playerRole, moveData) {
        if (this.phase !== 'REGULAR_TURN') return { success: false, error: 'Wrong phase' };
        if ((playerRole === 'p1' && this.turnIndex !== 0) || (playerRole === 'p2' && this.turnIndex !== 1)) {
            return { success: false, error: 'Not your turn' };
        }

        const player = this.players[playerRole];
        const { playedCardIds, drawCardId, bidDetails } = moveData; 

        // 1. Validate Ownership
        const playedCards = [];
        for (let id of playedCardIds) {
            const c = player.hand.find(h => h.id === id);
            if (!c) return { success: false, error: 'Card not in hand' };
            playedCards.push(c);
        }

        // 2. Validate Composition
        const digits = playedCards.filter(c => c.type === 'digit');
        const actions = playedCards.filter(c => c.type === 'action');
        
        if (digits.length !== 2) return { success: false, error: 'Must play exactly 2 digit cards' };
        if (actions.length > 1) return { success: false, error: 'Cannot play more than 1 action card' };

        // 3. Validate Math
        if (!this.isValidBid(bidDetails)) {
            return { success: false, error: 'Invalid Bid Math (Must be +1 to +10)' };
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

        // Switch Turn
        this.turnIndex = this.turnIndex === 0 ? 1 : 0;
        
        // Check if the NEW current player has lost
        this.checkWinCondition();

        return { success: true };
    }

    handleDraw(player, drawCardId) {
        const idx = this.tableCards.findIndex(c => c.id === drawCardId);
        if (idx === -1) return false;
        player.hand.push(this.tableCards[idx]);
        this.tableCards.splice(idx, 1);
        return true;
    }

    // --- MATH & VALIDATION ---

    isValidBid(bidDetails) {
        const { tens, units, actionCol } = bidDetails; 
        const lastRow = this.history[this.history.length - 1];
        
        let base = lastRow.value;

        // Apply Action Modifiers to the BASE (Previous Bid)
        if (actionCol === 1) {
            base = (base + 10) % 100;
        } else if (actionCol === 4) {
            base = (base - 10 + 100) % 100; 
        }

        const newValue = (tens * 10) + units;
        
        // Calculate diff (Modulo distance)
        const diff = (newValue - base + 100) % 100;

        // Valid if +1 to +10
        return (diff >= 1 && diff <= 10);
    }

    // --- WIN CONDITION CHECKER ---

    checkWinCondition() {
        // Who is about to play?
        const currentPlayerRole = this.turnIndex === 0 ? 'p1' : 'p2';
        const player = this.players[currentPlayerRole];

        if (!player) return false; // Should not happen

        // 1. Basic Check: Insufficient cards (need at least 2 digits to play)
        const digitCount = player.hand.filter(c => c.type === 'digit').length;
        if (digitCount < 2) {
            this.declareWinner(this.turnIndex === 0 ? 'p2' : 'p1', "Opponent has insufficient cards.");
            return true;
        }

        // 2. Advanced Check: Can they beat the current bid?
        if (!this.canMakeMove(player)) {
            this.declareWinner(this.turnIndex === 0 ? 'p2' : 'p1', "Opponent has no valid moves.");
            return true;
        }

        return false;
    }

    canMakeMove(player) {
        const lastRow = this.history[this.history.length - 1];
        const baseValue = lastRow.value;
        
        const digits = player.hand.filter(c => c.type === 'digit');
        const actions = player.hand.filter(c => c.type === 'action');

        // Helper to check validity
        const checkValue = (tens, units, actionMod) => {
            let base = baseValue;
            if (actionMod === 1) base = (base + 10) % 100;
            else if (actionMod === 4) base = (base - 10 + 100) % 100;

            const newValue = (tens * 10) + units;
            const diff = (newValue - base + 100) % 100;
            return (diff >= 1 && diff <= 10);
        };

        // A. Check pairs of digits (No Action Card)
        for (let i = 0; i < digits.length; i++) {
            for (let j = 0; j < digits.length; j++) {
                if (i === j) continue; 
                if (checkValue(digits[i].val, digits[j].val, null)) return true;
            }
        }

        // B. Check with Action Card
        if (actions.length > 0) {
            for (let i = 0; i < digits.length; i++) {
                for (let j = 0; j < digits.length; j++) {
                    if (i === j) continue;
                    if (checkValue(digits[i].val, digits[j].val, 1)) return true;
                    if (checkValue(digits[i].val, digits[j].val, 4)) return true;
                }
            }
        }

        return false;
    }

    declareWinner(winnerRole, reason) {
        this.winner = winnerRole;
        this.phase = 'GAME_OVER';
        this.winReason = reason;
    }

    // --- STATE HELPERS ---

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

    getPublicState() {
        return {
            phase: this.phase,
            turnIndex: this.turnIndex,
            history: this.history,
            tableCards: this.tableCards,
            winner: this.winner,
            winReason: this.winReason || null,
            remainingDeckCount: this.doubleDeck.length,
            players: {
                p1: { name: this.players.p1 ? this.players.p1.name : 'Player 1', cardCount: this.players.p1 ? this.players.p1.hand.length : 0 },
                p2: { name: this.players.p2 ? this.players.p2.name : 'Player 2', cardCount: this.players.p2 ? this.players.p2.hand.length : 0 }
            }
        };
    }

    getPlayerState(role) {
        const publicState = this.getPublicState();
        if (role === 'p1' && this.players.p1) {
            return { ...publicState, myHand: this.players.p1.hand, myRole: 'p1' };
        }
        if (role === 'p2' && this.players.p2) {
            return { ...publicState, myHand: this.players.p2.hand, myRole: 'p2' };
        }
        return { ...publicState, myHand: [], myRole: 'spectator' };
    }
}

module.exports = GameRoom;
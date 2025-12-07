const socket = io();

// --- GLOBAL STATE ---
// --- CONFIGURATION ---
// We append \uFE0E to force 'Text Presentation' so browsers don't 
// render them as default colored emojis (ignoring our CSS).
const SUIT_CONFIG = {
    'Stars':    { char: '\u2605\uFE0E', color: '#f1c40f' }, // Gold
    'Diamonds': { char: '\u2666\uFE0E', color: '#2980b9' }, // Blue
    'Clubs':    { char: '\u2663\uFE0E', color: '#27ae60' }, // Green
    'Hearts':   { char: '\u2665\uFE0E', color: '#c0392b' }, // Red
    'Spades':   { char: '\u2660\uFE0E', color: '#2c3e50' }  // Black
};
let myRole = null;
let myToken = localStorage.getItem('ca_token');
let currentRoomId = localStorage.getItem('ca_room');
let gameState = null;

// Interaction State
let currentSelection = null; // { id, type, source: 'hand'|'table', val, suit }
let stagedMove = {
    actionCol1: null,
    tens: null,
    units: null,
    actionCol4: null,
    draw: null
};
let swapSelection = { hand: null, table: null };


// --- 1. CONNECTION & LOBBY LOGIC ---

// Auto-reconnect if we have a token and room
if (myToken && currentRoomId) {
    // Attempt to rejoin the specific room
    socket.emit('join_game', { roomId: currentRoomId, token: myToken });
}

// Receive Lobby List updates
socket.on('lobby_update', (gamesList) => {
    // Only update lobby if we are currently looking at it
    const lobbyScreen = document.getElementById('lobby-screen');
    if (!lobbyScreen.classList.contains('hidden')) {
        renderLobby(gamesList);
    }
});

// Create a new game
function createGame() {
    const name = document.getElementById('username-input').value || 'Anonymous';
    socket.emit('create_game', name);
}

// Join an existing game
function joinGame(roomId) {
    const name = document.getElementById('username-input').value || 'Anonymous';
    
    // FIX: Do NOT delete the old token. Use it if it exists.
    const existingToken = localStorage.getItem('ca_token');
    
    // Set the room so we stay there if we refresh
    localStorage.setItem('ca_room', roomId);
    
    socket.emit('join_game', { 
        roomId: roomId, 
        playerName: name,
        token: existingToken // Send our ID proof to the server
    });
}


// Render the Lobby Table
function renderLobby(list) {
    const tbody = document.getElementById('lobby-body');
    const msg = document.getElementById('lobby-msg');
    tbody.innerHTML = '';

    if (list.length === 0) {
        msg.innerText = "No active games. Create one!";
        return;
    }
    msg.innerText = "";

    list.forEach(game => {
        const tr = document.createElement('tr');
        
        let actionBtn = '';
        
        // Check if I am already part of this game (Client-side guess)
        // Since we don't know for sure which game our token belongs to without asking server,
        // we functionally rely on the button behavior.
        // However, we can simply show "Join / Resume" if the game is full.
        
        if (game.status === 'WAITING') {
            actionBtn = `<button class="btn-join" onclick="joinGame('${game.roomId}')">Join Game</button>`;
        } else {
            // Even if it says "Watch", clicking this with your saved token 
            // will now put you back in the player seat automatically.
            actionBtn = `<button class="btn-watch" onclick="joinGame('${game.roomId}')">Watch / Resume</button>`;
        }

        tr.innerHTML = `
            <td>${game.p1Name}</td>
            <td>${game.p2Name}</td>
            <td>${game.status} (${game.spectatorCount} specs)</td>
            <td>${actionBtn}</td>
        `;
        tbody.appendChild(tr);
    });
}

// Leave game and return to Lobby
function leaveGame() {
    // Stop auto-joining this room on reload
    localStorage.removeItem('ca_room');
    
    // CRITICAL FIX: Do NOT delete 'ca_token'. 
    // We keep it so the server recognizes us if we rejoin.
    
    location.reload(); 
}

// Debug Helper: Reset Identity completely
function resetUser() {
    leaveGame();
}


// --- 2. GAME INITIALIZATION ---

socket.on('init_game', (data) => {
    myRole = data.role;
    myToken = data.token;
    
    // Save credentials
    localStorage.setItem('ca_token', myToken);
    
    // Switch Views
    document.getElementById('lobby-screen').classList.add('hidden');
    document.getElementById('game-ui').classList.remove('hidden');
    
    updateRoleDisplay();
    render(data.gameState);
});

socket.on('game_update', (state) => {
    render(state);
});

socket.on('error_message', (msg) => {
    const err = document.getElementById('error-display');
    if (err) {
        err.innerText = msg;
        setTimeout(() => err.innerText = '', 3000);
    } else {
        alert(msg);
    }
});


// --- 3. RENDERING ENGINE ---

function render(state) {
    gameState = state;
    
    // UPDATE 1: Phase Display
    const phaseEl = document.getElementById('game-phase');
    if (state.phase === 'GAME_OVER') {
        phaseEl.innerText = "Status: GAME OVER";
        phaseEl.style.color = "#e74c3c"; // Red text for visibility
        phaseEl.style.fontWeight = "bold";
    } else {
        phaseEl.innerText = `Phase: ${state.phase}`;
        phaseEl.style.color = "white";
        phaseEl.style.fontWeight = "normal";
    }
    
    // UPDATE 2: Turn Indicator / Win Message
    const turnEl = document.getElementById('turn-indicator');
    
    if (state.phase === 'GAME_OVER') {
        const winnerName = state.winner === 'p1' ? 'Player 1' : 'Player 2';
        // Simple, clean text
        turnEl.innerText = `${winnerName} Wins! (${state.winReason})`;
    } 
    else if (state.phase === 'P2_SWAP') {
        turnEl.innerText = "P2 may Swap a card.";
    } 
    else if (state.phase === 'P1_FIRST_BID') {
        turnEl.innerText = "P1 makes first bid.";
    } 
    else {
        turnEl.innerText = state.turnIndex === 0 ? "Player 1's Turn" : "Player 2's Turn";
    }

    // Disable controls if Game Over
    if (state.phase === 'GAME_OVER') {
        document.getElementById('staging-area').style.display = 'none';
        // Optional: Hide the "My Hand" section if you want a cleaner screenshot
        // document.getElementById('hand-container').parentElement.style.display = 'none'; 
    } else {
        updateControls(state);
    }

    renderHistory(state.history);
    renderTable(state.tableCards);
    renderHand(state.myHand || []);
}
function renderHistory(history) {
    const list = document.getElementById('history-list');
    list.innerHTML = '';
    history.forEach(row => {
        const div = document.createElement('div');
        div.className = 'history-row';
        div.innerHTML = `
            <span>${row.actionCol1 ? 'ACT' : '-'}</span>
            <span>${row.tens}</span>
            <span>${row.units}</span>
            <span>${row.actionCol4 ? 'ACT' : '-'}</span>
            <span>${row.value}</span>
        `;
        list.appendChild(div);
    });
    list.scrollTop = list.scrollHeight;
}

function renderTable(cards) {
    const container = document.getElementById('table-container');
    container.innerHTML = '';
    cards.forEach(card => {
        container.appendChild(createCardElement(card, 'table'));
    });
    document.getElementById('table-count').innerText = `(${cards.length})`;
}

function renderHand(cards) {
    const container = document.getElementById('hand-container');
    container.innerHTML = '';
    cards.forEach(card => {
        container.appendChild(createCardElement(card, 'hand'));
    });
}

function createCardElement(card, source) {
    const el = document.createElement('div');
    el.className = `card ${card.type}`;
    
    // CHANGE 1: New Symbol for Action Cards
    // If Digit -> Value. If Action -> ⬆ 10 ⬇
    el.innerText = card.type === 'digit' ? card.val : '\u2B06 10 \u2B07';
    
    // Suit Logic
    if (card.suit) {
        const config = SUIT_CONFIG[card.suit];
        if (config) {
            const suitDiv = document.createElement('div');
            suitDiv.className = 'suit-icon';
            suitDiv.innerText = config.char;
            suitDiv.style.color = config.color;
            
            // CHANGE 2: Removed the white color override.
            // Instead, we add a white outline (shadow) so Blue/Green/Red 
            // suits are visible against the Red Action Card background.
            if (card.type === 'action') {
                suitDiv.style.textShadow = '0 0 2px white, 0 0 2px white';
            }
            
            el.appendChild(suitDiv);
        }
    }

    el.onclick = () => selectCard(card, source, el);
    
    if (isStaged(card.id)) {
        el.style.opacity = '0.3';
        el.style.pointerEvents = 'none';
    }
    
    return el;
}

function updateRoleDisplay() {
    const roleMap = { 'p1': 'Player 1', 'p2': 'Player 2', 'spectator': 'Spectator' };
    document.getElementById('my-role').innerText = `Role: ${roleMap[myRole] || 'Unknown'}`;
}


// --- 4. INTERACTION & STAGING ---

function selectCard(card, source, element) {
    // 1. P2 Swap Phase Logic
    if (gameState.phase === 'P2_SWAP') {
        handleSwapSelection(card, source);
        return;
    }

    // 2. Regular Move Logic
    currentSelection = { ...card, source };
    
    // Highlight UI
    document.querySelectorAll('.card').forEach(c => c.classList.remove('selected'));
    element.classList.add('selected');

    // Auto-fill Draw slot if clicking table card (except in P1 first turn)
    if (source === 'table' && gameState.phase !== 'P1_FIRST_BID') {
        stageCard('draw');
    }
}

// Function triggered by clicking the slots (Tens, Units, etc)
// window.stageCard is used if you used onclick="stageCard()" in HTML
window.stageCard = (slotName) => {
    // Logic moved to tryFillSlot for cleaner code, calling it here for safety
    tryFillSlot(slotName);
};

// Event Listeners for Slots
document.getElementById('slot-tens').onclick = () => tryFillSlot('tens');
document.getElementById('slot-units').onclick = () => tryFillSlot('units');
document.getElementById('slot-action-1').onclick = () => tryFillSlot('actionCol1');
document.getElementById('slot-action-4').onclick = () => tryFillSlot('actionCol4');
document.getElementById('slot-draw').onclick = () => tryFillSlot('draw');

function tryFillSlot(slotName) {
    // 1. Unstage if clicking an already filled slot
    if (stagedMove[slotName]) {
        stagedMove[slotName] = null;
        updateStagingUI();
        render(gameState); // Re-render to un-dim the card
        return;
    }

    // 2. Validate Selection exists
    if (!currentSelection) return;

    // 3. Type Validation
    if ((slotName === 'tens' || slotName === 'units') && currentSelection.type !== 'digit') {
        alert("Must put a Digit card here.");
        return;
    }
    if (slotName.includes('action') && currentSelection.type !== 'action') {
        alert("Must put an Action card here.");
        return;
    }
    if (slotName === 'draw' && currentSelection.source !== 'table') {
        alert("Must draw from table.");
        return;
    }

    // 4. Assign
    stagedMove[slotName] = currentSelection;
    currentSelection = null; // Clear selection
    updateStagingUI();
    render(gameState); // Re-render to dim the card
}

function updateStagingUI() {
    fillSlotDiv('slot-tens', stagedMove.tens);
    fillSlotDiv('slot-units', stagedMove.units);
    fillSlotDiv('slot-action-1', stagedMove.actionCol1);
    fillSlotDiv('slot-action-4', stagedMove.actionCol4);
    fillSlotDiv('slot-draw', stagedMove.draw);
}

function fillSlotDiv(divId, card) {
    const el = document.getElementById(divId);
    if (card) {
        el.classList.add('filled');
        el.innerText = card.type === 'digit' ? card.val : 'A';
        el.style.borderColor = card.source === 'table' ? '#f1c40f' : 'white';
    } else {
        el.classList.remove('filled');
        el.style.borderColor = 'rgba(255,255,255,0.5)';
        // Reset Placeholder Text
        if (divId === 'slot-tens') el.innerText = "Tens";
        else if (divId === 'slot-units') el.innerText = "Units";
        else if (divId.includes('action')) el.innerText = "Act";
        else el.innerText = "None Selected";
    }
}

function isStaged(cardId) {
    return Object.values(stagedMove).some(c => c && c.id === cardId);
}

// Global Unstage helper (used by onclick in HTML)
window.unstage = (slotName) => {
    stagedMove[slotName] = null;
    updateStagingUI();
    render(gameState);
};


// --- 5. MOVE SUBMISSION ---

window.submitMove = () => {
    if (!stagedMove.tens || !stagedMove.units) {
        alert("Tens and Units are mandatory.");
        return;
    }
    
    if (stagedMove.actionCol1 && stagedMove.actionCol4) {
        alert("You can only play one action card.");
        return;
    }

    let actionCol = null;
    if (stagedMove.actionCol1) actionCol = 1;
    if (stagedMove.actionCol4) actionCol = 4;

    const playedCardIds = [];
    if (stagedMove.actionCol1) playedCardIds.push(stagedMove.actionCol1.id);
    if (stagedMove.actionCol4) playedCardIds.push(stagedMove.actionCol4.id);
    playedCardIds.push(stagedMove.tens.id);
    playedCardIds.push(stagedMove.units.id);

    const bidDetails = {
        tens: stagedMove.tens.val,
        units: stagedMove.units.val,
        actionCol: actionCol
    };

    // Draw Validation
    if (!stagedMove.draw && gameState.tableCards.length > 0) {
        alert("You must select a card to draw/take from the table.");
        return;
    }

    // PHASE SPECIFIC EMIT
    if (gameState.phase === 'P1_FIRST_BID') {
        // P1 Special Logic
        const allStaged = [stagedMove.actionCol1, stagedMove.actionCol4, stagedMove.tens, stagedMove.units].filter(c => c);
        const tableCardsUsed = allStaged.filter(c => c.source === 'table');
        const handCardsUsed = allStaged.filter(c => c.source === 'hand');

        if (tableCardsUsed.length !== 1) {
            alert("For the first bid, you must use exactly ONE card from the table (plus draw one at the end).");
            return;
        }

        socket.emit('p1_action_first_bid', {
            usedTableCardId: tableCardsUsed[0].id,
            usedHandCardIds: handCardsUsed.map(c => c.id),
            drawCardId: stagedMove.draw ? stagedMove.draw.id : null,
            bidDetails: bidDetails
        });

    } else {
        // Regular Move
        socket.emit('play_move', {
            playedCardIds: playedCardIds, // Hand cards only in regular move logic usually, validator checks ownership
            drawCardId: stagedMove.draw ? stagedMove.draw.id : null,
            bidDetails: bidDetails
        });
    }

    // Reset Staging
    stagedMove = { actionCol1: null, tens: null, units: null, actionCol4: null, draw: null };
    updateStagingUI();
};


// --- 6. P2 SWAP LOGIC ---

function handleSwapSelection(card, source) {
    if (source === 'hand') swapSelection.hand = card;
    if (source === 'table') swapSelection.table = card;
    
    // Highlight UI
    document.querySelectorAll('.card').forEach(c => c.classList.remove('selected'));
    // (Optional: You could add logic here to visually keep both selected, 
    // but the button text is the main feedback mechanism currently)
    
    // Enable button if both selected
    const btn = document.getElementById('btn-swap');
    if (swapSelection.hand && swapSelection.table) {
        // FIX: Check type strictly. If it is a digit, use the value (even if 0). 
        // Otherwise (for Action cards), use 'A'.
        const hVal = swapSelection.hand.type === 'digit' ? swapSelection.hand.val : 'A';
        const tVal = swapSelection.table.type === 'digit' ? swapSelection.table.val : 'A';
        
        btn.innerText = `Swap ${hVal} with ${tVal}`;
        btn.classList.remove('hidden'); // Ensure button is visible
    }
}

window.submitSwap = () => {
    if(!swapSelection.hand || !swapSelection.table) return;
    socket.emit('p2_action_swap', {
        handCardId: swapSelection.hand.id,
        tableCardId: swapSelection.table.id,
        skip: false
    });
    swapSelection = { hand: null, table: null };
};

window.skipSwap = () => {
    socket.emit('p2_action_swap', { skip: true });
};


// --- 7. UI CONTROLS MANAGER (FIXED) ---

function updateControls(state) {
    const isP2Swap = state.phase === 'P2_SWAP';
    const isMyTurn = (state.phase === 'REGULAR_TURN' && 
                      ((myRole === 'p1' && state.turnIndex === 0) || 
                       (myRole === 'p2' && state.turnIndex === 1))) ||
                     (state.phase === 'P1_FIRST_BID' && myRole === 'p1');

    const stagingArea = document.getElementById('staging-area');
    const stagingSlots = document.querySelector('.staging-slots'); // FIXED: Class selector
    const btnSubmit = document.getElementById('btn-submit');
    const btnSwap = document.getElementById('btn-swap');
    const btnSkip = document.getElementById('btn-skip');

    // Default: Reset
    stagingArea.style.display = 'none';
    stagingSlots.classList.remove('hidden');
    btnSubmit.classList.remove('hidden');
    btnSwap.classList.add('hidden');
    btnSkip.classList.add('hidden');

    if (isP2Swap && myRole === 'p2') {
        stagingArea.style.display = 'block'; 
        stagingSlots.classList.add('hidden'); // Hide slots
        btnSubmit.classList.add('hidden');    // Hide submit
        
        btnSkip.classList.remove('hidden');
        btnSwap.classList.remove('hidden');   // Show swap
    } 
    else if (isMyTurn) {
        stagingArea.style.display = 'block';
        // Ensure standard buttons are visible
        stagingSlots.classList.remove('hidden');
        btnSubmit.classList.remove('hidden');
    }
}
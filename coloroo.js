// Coloroo — Trouver le carré dont la couleur diffère légèrement des autres.
// À chaque niveau réussi, la grille s'agrandit (jusqu'à 7x7) et l'écart de couleur
// diminue. Pas de chrono : la partie s'arrête à la première erreur.

const MIN_GRID_SIZE = 2;
const MAX_GRID_SIZE = 7;
// Écart de couleur mesuré dans OKLab, un espace où une même distance paraît à peu
// près aussi visible quelle que soit la teinte : aucun tirage n'est avantagé.
// L'écart suit une exponentielle décroissante : il chute vite sur les premiers
// niveaux, puis se tasse vers MIN_COLOR_GAP, presque invisible.
const FIRST_COLOR_GAP = 0.16;
const COLOR_GAP_DECAY = 0.88; // plus petit = chute plus rapide
const MIN_COLOR_GAP = 0.006;

let database = null;
let level = 1;
let oddIndex = -1;
let locked = false;        // clics ignorés entre deux grilles
let gameEnded = false;
let messageTimer = null;
let finalResult = null;    // { levels, timestamp }

document.addEventListener('DOMContentLoaded', () => {
    initializeFirebase();
    setupEventListeners();

    if (isTodayCompleted()) {
        blockGame();
    } else {
        startLevel();
        showMessage('Touchez le carré de couleur différente !', 'info', 0);
    }
});

// ---------- Firebase ----------

function initializeFirebase() {
    try {
        if (typeof initFirebase === 'function') {
            database = initFirebase();
        }
    } catch (error) {
        console.warn('Firebase non disponible:', error);
        database = null;
    }
}

// ---------- Dates / stockage local ----------

function getTodayKey() {
    const today = new Date();
    return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

function isTodayCompleted() {
    // En local, on peut rejouer à volonté pour tester
    if (['localhost', '127.0.0.1'].includes(location.hostname)) return false;
    return localStorage.getItem(`coloroo-completed-${getTodayKey()}`) === 'true';
}

function markTodayCompleted() {
    localStorage.setItem(`coloroo-completed-${getTodayKey()}`, 'true');
}

// ---------- Difficulté ----------

// 2x2, puis une ligne et une colonne de plus tous les 3 niveaux : 7x7 dès le niveau 15.
function gridSizeForLevel(n) {
    return Math.min(MAX_GRID_SIZE, MIN_GRID_SIZE + Math.floor(n / 3));
}

function colorGapForLevel(n) {
    return MIN_COLOR_GAP + (FIRST_COLOR_GAP - MIN_COLOR_GAP) * Math.pow(COLOR_GAP_DECAY, n - 1);
}

// ---------- Couleurs ----------

// OKLab -> [r, g, b] entiers 0-255, ou null si l'écran ne peut pas afficher la couleur.
function oklabToRgb([L, a, b]) {
    const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
    const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
    const s = Math.pow(L - 0.0894841775 * a - 1.2914855480 * b, 3);
    const linear = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    ];
    if (linear.some(c => c < 0 || c > 1)) return null;
    return linear.map(c => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)));
}

function rgbToOklab(rgb) {
    const [r, g, b] = rgb.map(v => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ];
}

function colorDistance(rgbA, rgbB) {
    const a = rgbToOklab(rgbA);
    const b = rgbToOklab(rgbB);
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// Tire une couleur de base et sa voisine à la distance voulue. L'arrondi en RGB
// déforme les tout petits écarts : on vérifie donc la distance réellement affichée.
function pickColors(gap) {
    let best = null;
    for (let attempt = 0; attempt < 300; attempt++) {
        const hue = Math.random() * 2 * Math.PI;
        const chroma = 0.07 + Math.random() * 0.07;
        const base = [0.55 + Math.random() * 0.23, chroma * Math.cos(hue), chroma * Math.sin(hue)];

        // Au moins 70 % de l'écart porte sur la luminosité, pour que le jeu reste
        // jouable par les personnes daltoniennes.
        const lightPart = (0.7 + Math.random() * 0.3) * (Math.random() < 0.5 ? -1 : 1);
        const tintPart = Math.sqrt(1 - lightPart * lightPart);
        const angle = Math.random() * 2 * Math.PI;
        const odd = [
            base[0] + gap * lightPart,
            base[1] + gap * tintPart * Math.cos(angle),
            base[2] + gap * tintPart * Math.sin(angle)
        ];

        const baseRgb = oklabToRgb(base);
        const oddRgb = oklabToRgb(odd);
        if (!baseRgb || !oddRgb) continue;

        const error = Math.abs(colorDistance(baseRgb, oddRgb) - gap) / gap;
        if (!best || error < best.error) best = { baseRgb, oddRgb, error };
        if (error < 0.08) break;
    }
    return best;
}

// ---------- Logique de jeu ----------

function setupEventListeners() {
    document.getElementById('coloroo-grid').addEventListener('click', (e) => {
        const cell = e.target.closest('.coloroo-cell');
        if (cell) onCellClick(cell);
    });

    document.getElementById('view-leaderboard-btn').addEventListener('click', showLeaderboard);
    document.getElementById('close-leaderboard').addEventListener('click', closeLeaderboard);
    document.getElementById('submit-coloroo-score-btn').addEventListener('click', submitColorooScore);
    document.getElementById('skip-coloroo-score-btn').addEventListener('click', closeResultModal);
    document.getElementById('coloroo-player-name').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitColorooScore();
    });

    window.addEventListener('click', (e) => {
        if (e.target === document.getElementById('leaderboard-modal')) closeLeaderboard();
    });
}

function startLevel() {
    const size = gridSizeForLevel(level);
    const { baseRgb, oddRgb } = pickColors(colorGapForLevel(level));
    oddIndex = Math.floor(Math.random() * size * size);

    const grid = document.getElementById('coloroo-grid');
    grid.style.gridTemplateColumns = `repeat(${size}, 1fr)`;
    grid.style.gridTemplateRows = `repeat(${size}, 1fr)`;
    grid.innerHTML = '';
    for (let i = 0; i < size * size; i++) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'coloroo-cell';
        cell.dataset.index = i;
        cell.setAttribute('aria-label', `Ligne ${Math.floor(i / size) + 1}, colonne ${i % size + 1}`);
        cell.style.backgroundColor = `rgb(${(i === oddIndex ? oddRgb : baseRgb).join(', ')})`;
        grid.appendChild(cell);
    }

    locked = false;
    document.getElementById('level').textContent = level;
}

function onCellClick(cell) {
    if (gameEnded || locked) return;

    if (Number(cell.dataset.index) === oddIndex) {
        // Courte pause : un double-clic ne doit pas toucher la grille suivante
        locked = true;
        clearMessage();
        cell.classList.add('found');
        level++;
        setTimeout(startLevel, 350);
        return;
    }

    cell.classList.add('wrong');
    endGame();
}

function endGame() {
    gameEnded = true;
    showMessage('❌ Raté ! La bonne case est entourée', 'error');
    document.querySelector(`.coloroo-cell[data-index="${oddIndex}"]`).classList.add('answer');
    finalResult = { levels: level - 1, timestamp: Date.now() };
    markTodayCompleted();
    // Laisse le temps de voir où était la bonne case
    setTimeout(showResultModal, 1800);
}

// ---------- Rendu ----------

// duration = 0 : le message reste affiché jusqu'au suivant
function showMessage(text, type, duration = 2500) {
    clearTimeout(messageTimer);
    const messageEl = document.getElementById('message');
    messageEl.textContent = text;
    messageEl.className = `message ${type}`;
    if (duration) messageTimer = setTimeout(clearMessage, duration);
}

function clearMessage() {
    clearTimeout(messageTimer);
    const messageEl = document.getElementById('message');
    messageEl.textContent = '';
    messageEl.className = 'message';
}

// ---------- Blocage (une partie par jour) ----------

function blockGame() {
    gameEnded = true;
    const messageEl = document.getElementById('message');
    messageEl.innerHTML = '🎉 <strong>Vous avez déjà joué à Coloroo aujourd\'hui !</strong><br>Revenez demain pour une nouvelle partie ! 🎨';
    messageEl.className = 'message success';
    messageEl.style.display = 'block';

    document.querySelectorAll('.coloroo-grid, .coloroo-stats').forEach(el => {
        el.style.display = 'none';
    });
}

// ---------- Modale de résultat ----------

function showResultModal() {
    closeLeaderboard();
    const { levels } = finalResult;
    document.getElementById('coloroo-result-text').textContent = levels === 0
        ? 'Aucun niveau réussi cette fois : revenez demain !'
        : `Vous avez réussi ${levels} niveau${levels > 1 ? 'x' : ''} !`;
    document.getElementById('result-level').textContent = levels;

    const modal = document.getElementById('coloroo-result-modal');
    modal.classList.add('show');
    document.getElementById('coloroo-player-name').focus();
}

function closeResultModal() {
    document.getElementById('coloroo-result-modal').classList.remove('show');
}

async function submitColorooScore() {
    const submitBtn = document.getElementById('submit-coloroo-score-btn');
    if (submitBtn.disabled) return;

    const playerName = sanitizeName(document.getElementById('coloroo-player-name').value);
    if (playerName.length < 2) {
        showNameError('coloroo-player-name');
        return;
    }

    if (!database) {
        showMessage('⚠️ Configurez Firebase pour activer le classement', 'info');
        closeResultModal();
        return;
    }

    submitBtn.disabled = true;

    try {
        await database.ref(`scores/${getTodayKey()}/coloroo`).push({
            name: playerName,
            levels: finalResult.levels,
            time: 0, // inutilisé, mais les règles Firebase documentées exigent ce champ
            difficulty: 'coloroo',
            date: new Date().toISOString(),
            timestamp: finalResult.timestamp
        });
        closeResultModal();
        showMessage('🎉 Score enregistré avec succès !', 'success');
    } catch (error) {
        console.error('Erreur lors de l\'enregistrement:', error);
        showNameError('coloroo-player-name', 'Erreur lors de l\'enregistrement, réessayez');
        submitBtn.disabled = false;
    }
}

// ---------- Classement ----------

// Le plus de niveaux réussis d'abord ; à égalité, le premier à avoir fait ce score.
function compareScores(a, b) {
    return (b.levels || 0) - (a.levels || 0) || (a.timestamp || 0) - (b.timestamp || 0);
}

async function showLeaderboard() {
    const listEl = document.getElementById('leaderboard-list');
    const userRankDiv = document.getElementById('user-rank');

    document.getElementById('leaderboard-modal').classList.add('show');
    listEl.innerHTML = '<div class="loading">Chargement du classement...</div>';
    userRankDiv.style.display = 'none';

    if (!database) {
        listEl.innerHTML = '<div class="loading">⚠️ Le classement nécessite la configuration de Firebase.</div>';
        return;
    }

    try {
        const snapshot = await database.ref(`scores/${getTodayKey()}/coloroo`).once('value');
        const scores = [];
        snapshot.forEach((child) => { scores.push(child.val()); });

        if (scores.length === 0) {
            listEl.innerHTML = '<div class="loading">Aucun score enregistré pour Coloroo aujourd\'hui</div>';
            return;
        }

        scores.sort(compareScores);
        listEl.innerHTML = '';
        scores.forEach((s, index) => {
            const rank = index + 1;
            const medal = ['🥇', '🥈', '🥉'][index] || '';
            const item = document.createElement('div');
            item.className = 'leaderboard-item';
            if (rank <= 3) item.classList.add('top-3');
            const date = new Date(s.date).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
            item.innerHTML = `
                <div class="rank-col">${medal} ${rank}</div>
                <div class="name-col">${escapeHtml(s.name)}</div>
                <div class="time-col">🎨 ${Number(s.levels) || 0}</div>
                <div class="date-col">${date}</div>
            `;
            listEl.appendChild(item);
        });

        if (finalResult) {
            const position = scores.filter(s => compareScores(s, finalResult) < 0).length + 1;
            userRankDiv.textContent = `🎯 Votre partie : ${position}${position === 1 ? 'er' : 'ème'} rang aujourd'hui`;
            userRankDiv.style.display = 'block';
        }
    } catch (error) {
        console.error('Erreur lors du chargement du classement:', error);
        listEl.innerHTML = '<div class="loading">Erreur lors du chargement du classement</div>';
    }
}

function closeLeaderboard() {
    document.getElementById('leaderboard-modal').classList.remove('show');
}

// ---------- Utilitaires ----------

// Affichée sous le champ, car le message général est caché derrière la fenêtre.
function showNameError(inputId, text = 'Entrez un nom de 2 à 10 caractères (lettres ou chiffres)') {
    const input = document.getElementById(inputId);
    let err = input.parentElement.querySelector('.name-error');
    if (!err) {
        err = document.createElement('div');
        err.className = 'name-error';
        input.insertAdjacentElement('afterend', err);
    }
    err.textContent = text;
    input.classList.remove('invalid');
    void input.offsetWidth;
    input.classList.add('invalid');
    input.focus();
    clearTimeout(err._hideTimer);
    err._hideTimer = setTimeout(() => { err.remove(); input.classList.remove('invalid'); }, 3500);
}

function sanitizeName(name) {
    return name.trim().substring(0, 10)
        .replace(/[^a-zA-Z0-9àâäéèêëïîôùûüÿæœçÀÂÄÉÈÊËÏÎÔÙÛÜŸÆŒÇ\s'-]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

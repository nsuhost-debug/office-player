const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, powerSaveBlocker, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

// Allow audio to start without any click, and keep timers running when hidden
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus', '.webm']);
const startedAt = Date.now();
const startHidden = process.argv.includes('--hidden');

let win = null;
let tray = null;
let quitting = false;
let settings = null;
let balloonShown = false;
const fired = {};

const defaults = () => ({
  musicFolder: '',
  adsFolder: '',
  adsEnabled: true,
  adMinute: 0,
  adDuck: 20,
  shuffle: true,
  volume: 80,
  autoStart: true,
  schedules: [{ time: '08:25', file: '', enabled: true }]
});

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    return { ...defaults(), ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch (e) {
    return defaults();
  }
}

function writeSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch (e) {}
}

function applyAutoStart() {
  if (!app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: !!settings.autoStart, args: ['--hidden'] });
}

function scan(dir, depth = 0, out = []) {
  if (!dir || depth > 6) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) scan(p, depth + 1, out);
    else if (AUDIO_EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 400,
    height: 620,
    minWidth: 360,
    minHeight: 560,
    show: !startHidden,
    title: 'Office Player',
    backgroundColor: '#0e1222',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false
    }
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'index.html'));

  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
      if (tray && !balloonShown && process.platform === 'win32') {
        balloonShown = true;
        try {
          tray.displayBalloon({
            title: 'Office Player',
            content: 'Still playing in the background. Use the tray icon to open or exit.'
          });
        } catch (err) {}
      }
    }
  });
  win.on('session-end', () => { quitting = true; });
}

function createTray() {
  let img = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
  if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('Office Player');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Office Player', click: showWindow },
    { type: 'separator' },
    { label: 'Play / Pause', click: () => send('command', 'toggle') },
    { label: 'Next', click: () => send('command', 'next') },
    { label: 'Previous', click: () => send('command', 'prev') },
    { type: 'separator' },
    { label: 'Exit', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

// Checks the clock every second and tells the player when something is due
function tick() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const hm = hh + ':' + mm;
  const day = now.toDateString();

  (settings.schedules || []).forEach((s, i) => {
    if (!s.enabled || !s.file || s.time !== hm) return;
    const key = 's' + i + '|' + day + '|' + hm;
    if (fired[key]) return;
    fired[key] = true;
    send('trigger', { type: 'schedule', file: s.file, label: s.time });
  });

  if (settings.adsEnabled && settings.adsFolder && now.getMinutes() === Number(settings.adMinute)) {
    const key = 'ad|' + day + '|' + hh;
    if (!fired[key]) {
      fired[key] = true;
      // do not fire an ad in the first 90 seconds after the app starts
      if (Date.now() - startedAt > 90000) send('trigger', { type: 'ad' });
    }
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => {});

  ipcMain.handle('get-state', () => ({ settings }));
  ipcMain.handle('save-settings', (_e, s) => {
    settings = { ...settings, ...s };
    writeSettings();
    applyAutoStart();
    return true;
  });
  ipcMain.handle('pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('pick-file', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus'] }]
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('scan', (_e, dir) =>
    scan(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  );
  ipcMain.on('now-playing', (_e, text) => {
    if (tray) tray.setToolTip(('Office Player - ' + (text || '')).slice(0, 120));
  });

  app.whenReady().then(() => {
    settings = loadSettings();
    Menu.setApplicationMenu(null);
    powerSaveBlocker.start('prevent-app-suspension');
    createWindow();
    createTray();
    applyAutoStart();
    writeSettings();
    setInterval(tick, 1000);
  });
}

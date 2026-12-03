const { app, desktopCapturer, screen } = require('electron');
const fs = require('fs');
const path = require('path');
app.whenReady().then(async () => {
  const d = screen.getPrimaryDisplay();
  const { width, height } = d.size;
  const scale = d.scaleFactor;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) },
  });
  const s = sources[0];
  const out = path.join(__dirname, '..', 'preview', process.argv[2] || 'screen.png');
  fs.writeFileSync(out, s.thumbnail.toPNG());
  console.log('saved', out, s.thumbnail.getSize());
  app.quit();
});

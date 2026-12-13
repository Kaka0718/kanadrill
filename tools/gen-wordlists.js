// writes wordlists/<lesson>.txt from lessons.js so the list can be imported on a tablet
const fs = require('fs');
const path = require('path');
const LESSONS = require('../lessons.js');

const dir = path.join(__dirname, '..', 'wordlists');
fs.mkdirSync(dir, { recursive: true });
LESSONS.forEach(l => {
  const file = path.join(dir, `${l.name}.txt`);
  fs.writeFileSync(file, l.text.replace(/\r?\n/g, '\n') + '\n', 'utf8');
  console.log(`${path.relative(path.join(__dirname, '..'), file)}  ${l.text.trim().split('\n').length} lines`);
});

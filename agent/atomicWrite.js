const fs = require('fs');

/**
 * Write a temp file, then rename it over the old one. rename() within one
 * filesystem is atomic, so a kill mid-write leaves either the old or the new
 * file, never half of one; `flush` makes that true for a power cut too.
 */
function atomicWrite(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, { flush: true });
  fs.renameSync(tmp, file);
}

module.exports = { atomicWrite };

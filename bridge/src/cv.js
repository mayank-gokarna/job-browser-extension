'use strict';
// Turns an uploaded CV (PDF, DOCX, TXT/MD) into plain text.

async function cvToText({ base64, fileName = '', mime = '' }) {
  const buf = Buffer.from(base64 || '', 'base64');
  if (!buf.length) throw new Error('Empty file');
  const name = fileName.toLowerCase();

  if (name.endsWith('.pdf') || mime === 'application/pdf') {
    // Import the library file directly: pdf-parse's index runs a debug self-test otherwise.
    const pdfParse = require('pdf-parse/lib/pdf-parse.js');
    const r = await pdfParse(buf);
    return clean(r.text);
  }
  if (name.endsWith('.docx') || mime.includes('officedocument.wordprocessingml')) {
    const mammoth = require('mammoth');
    const r = await mammoth.extractRawText({ buffer: buf });
    return clean(r.value);
  }
  if (name.endsWith('.doc')) {
    throw new Error('Old .doc files are not supported. Save the CV as .docx or PDF and upload again.');
  }
  if (name.endsWith('.txt') || name.endsWith('.md') || mime.startsWith('text/')) {
    return clean(buf.toString('utf8'));
  }
  throw new Error(`Unsupported CV type: ${fileName || mime}. Use PDF, DOCX or TXT.`);
}

function clean(t) {
  return String(t || '')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

module.exports = { cvToText };

'use strict';
let current = { dataDir: '', kernelDir: '', extensionsDir: '' };
function configure(value) { current = Object.assign({}, current, value || {}); }
function get() { return current; }
module.exports = { configure, get };

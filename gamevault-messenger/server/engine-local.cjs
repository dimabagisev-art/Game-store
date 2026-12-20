// Stockfish 11's Emscripten loader expects fetch() only in browsers. This preload
// applies solely to the UCI child, which must load its bundled WASM from disk.
globalThis.fetch = undefined;

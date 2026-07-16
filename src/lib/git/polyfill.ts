/**
 * isomorphic-git expects a global Buffer. Vite/browser does not provide one.
 * Import this before any isomorphic-git import.
 */
import { Buffer } from 'buffer';

(globalThis as { Buffer?: typeof Buffer }).Buffer ??= Buffer;

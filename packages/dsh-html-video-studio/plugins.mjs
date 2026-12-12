/**
 * The DSH loader entry for `dsh plugin add @dsh/html-video-studio`.
 *
 * A profile's composition names this module; whatever it returns is mounted for
 * the agent. Both halves are shipped as plain ESM, so no build step runs at
 * install time.
 *
 * @module @dsh/html-video-studio/plugins
 */

import { apply, inject, name } from './lib/index.js'

/** Agent-plane plugin: the studio tools (render, media, vision review). */
export const studio = { name, inject, apply }

export default [studio]

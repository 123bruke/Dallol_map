// Copy the static CesiumJS assets into public/cesium so the viewer can load
// its workers, textures and widgets from /cesium at runtime.
import { cpSync, mkdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'node_modules', 'cesium', 'Build', 'Cesium')
const target = path.join(root, 'public', 'cesium')

if (!existsSync(source)) {
  console.warn('Cesium build folder not found. Run npm install first.')
  process.exit(0)
}

mkdirSync(target, { recursive: true })
for (const folder of ['Assets', 'ThirdParty', 'Widgets', 'Workers']) {
  cpSync(path.join(source, folder), path.join(target, folder), { recursive: true })
}
console.log('Cesium static assets copied to public/cesium')

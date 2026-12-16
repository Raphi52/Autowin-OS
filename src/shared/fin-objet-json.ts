/** Indice après l’accolade fermante, ou -1 si l’objet est incomplet. La validation reste à JSON.parse. */
export function finObjetJson(raw: string, debut: number): number {
  if (raw[debut] !== '{') return -1
  let profondeur = 0
  let dansChaine = false
  for (let k = debut; k < raw.length; k++) {
    const c = raw[k]
    if (dansChaine) {
      if (c === '\\') k++
      else if (c === '"') dansChaine = false
    } else if (c === '"') dansChaine = true
    else if (c === '{') profondeur++
    else if (c === '}' && --profondeur === 0) return k + 1
  }
  return -1
}

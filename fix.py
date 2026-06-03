with open('app/page.tsx', 'r') as f:
    content = f.read()

old = '                    const parsed = parseChord(chord);\n                    const flatIdx = getFlatIndex(barIdx, slotIdx);\n\n                    return ('
new = '                    const parsed = parseChord(chord);\n                    const flatIdx = getFlatIndex(barIdx, slotIdx);\n                    const prevChord = slotIdx > 0 ? measure.chords[slotIdx - 1] : barIdx > 0 ? grid.measures[barIdx - 1].chords[grid.measures[barIdx - 1].chords.length - 1] : null;\n                    const isRepeat = chord.trim() !== "" && prevChord !== null && chord.trim().toLowerCase() === prevChord.trim().toLowerCase();\n\n                    return ('

if old in content:
    content = content.replace(old, new, 1)
    with open('app/page.tsx', 'w') as f:
        f.write(content)
    print("SUCCESS")
else:
    print("NOT FOUND")
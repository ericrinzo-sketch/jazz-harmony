# Jazz Harmony App — Notes de projet

## Contexte général
App Next.js/TypeScript d'analyse harmonique jazz.
Fichier principal : `app/page.tsx`
Dossier : `/Users/ericrinzo/jazz-harmony`

---

## Ce qui a été fait

### 1. Voice leading / Lignes guides
- Priorité aux mouvements demi-ton et notes communes entre accords
- Philosophie guide tones Barry Harris / Berklee
- Un mouvement d'un ton entier est normal sur certains enchaînements (ex : II-V quand les positions ne permettent pas le demi-ton)

### 2. Barry Harris — ce qu'il préconise
- La gamme bebop (Mixolydien + 7e majeure comme note de passage) comme source de tout
- Deux accords dans un seul accord : G7 = G majeur + Bº7 (bascule entre les deux)
- Le concept "6th diminished" : G6 ↔ Bº7 en alternance
- Mouvement contraire entre les voix
- Pas de tensions arbitraires — tout vient de la gamme bebop

### 3. Prompt "Style Django Reinhardt" — intégré dans l'app
Intégré dans `buildDjangoVocabulary()` — s'adapte par bloc/accord.

#### Sources utilisées
- Ben Givan, *Discontinuity in the Music of Django Reinhardt* (analyse académique complète)
- Premier Guitar — Django's Gypsy-Jazz Secrets
- JazzGuitar.be — Gypsy Jazz in the Style of Django Reinhardt

---

## Les 7 Secrets Django (à appliquer par accord)

### ① Répétition de phrase avec variation
Reprends la même idée 2-3 fois, mais change à chaque fois :
- Le point de départ dans la mesure (temps 1, puis temps 3, puis "et" du 2)
- La durée d'une note (une croche devient une noire)
- L'ornement (vibrato, glissé, trille)

### ② Décalage rythmique (Rhythmic Displacement)
- Transpose la même phrase un temps plus tard ou plus tôt
- Commence parfois sur le "et" au lieu du temps
- Variante : commence la phrase un TON plus haut ou plus bas (séquence mélodique)

### ③ Discontinuité / Stratification (Ben Givan)
Django pense sur 3 niveaux :
- **FOREGROUND** : ligne improvisée originale, note à note
- **PARAPHRASE** : fragment de la mélodie du morceau (1-2 mesures)
- **BACKGROUND** : figure ostinato répétitive (repos créatif, maintient le groove)
Insérer un niveau BACKGROUND quand une idée se termine, avant d'attaquer la suivante.

### ④ Double-temps (Double-Time Excursion)
- Entre deux phrases lentes, insérer un run rapide en double-temps
- Ces runs sont souvent chromatiques, ascendants, sur 1-2 octaves
- Durée : 2-4 temps maximum, puis retour au tempo principal

### ⑤ Marqueurs structurels en octaves
- Au début d'une nouvelle section : geste court (4-5 notes) en octaves
- Ce geste peut anticiper légèrement le downbeat ("trop tôt" d'un temps)

### ⑥ Call and Response avec soi-même
- Alterne : 2 mesures de ligne mélodique / 2 mesures d'accords en riff
- Le riff chordal est répétitif (ostinato), la ligne mélodique est libre

### ⑦ Run chromatique comme pont
- Pour traverser un grand écart de registre, utilise une gamme chromatique
- Commence sur un temps différent à chaque fois
- Longueur variable : 4 notes, 8 notes, ou une octave complète

---

## Couleurs harmoniques Django par type d'accord

| Accord | Couleur principale | Secret Django |
|--------|-------------------|---------------|
| Majeur (maj, maj7) | Arpège 6/9 · 3e et 6te avec vibrato | Call & Response · répétition décalée croche |
| Mineur (min, min7, min6) | Mineur 6 (1–♭3–5–6) · harmonique mineure | Octaves marqueur · répétition croche |
| Dominant 7 | Dim7 ½ ton au-dessus (♭9) · harmonique mineure résolution | Double-temps chromatique · transpose ½ ton bas |
| Demi-diminué (min7b5) | Dim7 rotation · b5 comme départ | Séquence tierce mineure plus haut |
| Diminué (dim) | Symétrie par tierce mineure | Double-temps tourbillon · displacement croche |
| Cadence II–V–I | Calme sur II · double-temps V · résolution 3e du I | Même phrase II et V, transposée ½ ton bas sur V |

---

## Test sur Minor Swing (Am)

Grille : Am | Am | Dm | Dm | Am | E7 | Am | E7

- **Am** : arpège Am6 montant, vibrato sur F# (6te), répétition décalée croche
- **Dm** : ostinato D-F (background), puis arpège Dm6 descendant
- **Am→E7** : paraphrase mélodie Minor Swing, puis double-temps sur E7 (G#dim7)
- **Final** : geste en octaves A-B-C-D-E comme marqueur, call & response

---

## Structure du code — points clés

```
buildDjangoVocabulary(chords, blockType?)  → DjangoVocabSection[]
  └─ appelé dans buildMusicalBlock() → stocké dans block.djangoVocab / block.djangoIndications
  └─ affiché dans BlockImprovCard via bouton "secrets django ↓"

getBlockImprovTabs(block, key) → Record<ImprovTabId, string[]>
  └─ tabs : SIMPLE · COULEUR · TENSION

BlockImprovCard
  └─ state : open, tab, chordAloneOpen, fullOpen, djangoOpen
  └─ section Django : collapsible, affiche djangoVocab + djangoIndications
```

---

## Idées d'améliorations futures

- [ ] Ajouter d'autres styles : Wes Montgomery, Joe Pass, Charlie Christian
- [ ] Ajouter un mode "Barry Harris" avec les accords alternants 6th/dim
- [ ] Générer des exemples de phrases notation ABC ou VexFlow
- [ ] Ajouter un mode "Blues" avec couleurs I7-IV7-V7 spécifiques Django
- [ ] Connecter à une IA pour générer des lignes mélodiques en temps réel
- [ ] Export PDF de la fiche d'analyse complète

---

## Historique des sessions

### Session — 17 mai 2026
- Reprise du contexte voice leading + Barry Harris
- Recherche approfondie sur Django Reinhardt (sources : Ben Givan, Premier Guitar, JazzGuitar.be)
- Création du prompt Django complet avec les 7 secrets
- Test sur Minor Swing (Am)
- Création du prompt Cursor pour intégration dans `buildDjangoVocabulary` + affichage dans `BlockImprovCard`
- Prompt Cursor pour changer le son de la ligne guide : synthé vibraphone (attaque rapide + décroissance exponentielle) à la place du son sinus/triangle années 60

---

## Grilles testées dans l'app

### After You've Gone (Henry Creamer & Turner Layton, 1918)
Standard enregistré plusieurs fois par Django Reinhardt.
Tonalité : Sol majeur (G)

**Grille courte (16 mesures) :**
```
C  |  %  |  Cm  |  %
G  |  %  |  E7  |  %
A7 |  %  |  D7  |  %
G  |  %  |  %   |  G7
```

**Grille complète jazz manouche (24 mesures) :**
```
C    |  %  |  Cm  |  %
G    |  %  |  E7  |  %
Am   |  E7 |  Am  |  Cm6
G/D  |  B7 |  Em  |  C#°
G/D  |  %  |  D7  |  %
G    |  %  |  %   |  G7
```

**Points harmoniques clés :**
- `C → Cm → G → E7` : emprunt au mineur parallèle + dominante secondaire de Am
- `G/D → B7 → Em → C#°` : descente chromatique aux basses, C#° passage vers G/D
- `A7 → D7` : chaîne de dominantes V/V → V avant retour G
- Secret Django ⑤ recommandé : marqueur en octaves sur le Em (début de section)

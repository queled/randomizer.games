#!/usr/bin/env node
/**
 * Remet au propre la série des jeux (Game.series), qui réunit les fiches sous
 * « Dans la même série » : elle venait de deux imports, avec plusieurs écritures
 * pour une même série, et manquait à la moitié des jeux.
 *
 * Les noms sont ceux de rando-list. Un jeu de deux séries les porte toutes les
 * deux, séparées par un point-virgule. Un jeu seul dans la sienne la garde, pour
 * le jour où un autre le rejoint. Les nouveaux jeux reçoivent la leur des synchros
 * rando-list, Archipelago et APWorlds (helpers/game-series.js).
 *
 * Usage:
 *   node scripts/migrations/set-game-series.js --dry-run
 *   node scripts/migrations/set-game-series.js            # écrit, après avoir sauvegardé les anciennes valeurs
 */

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });
const connectDB = require('../../config/database');
const { Game } = require('../../models');
const { listedSeries } = require('../../helpers/game-series');

const SERIES = {
  'Adventure Island': 'ai2 sai2',
  'Age of Empires': 'aoe2 aoe2de aoe4 aomee aomr',
  'Animal Crossing': 'ac acww',
  'Ape Escape': 'ae ae2 ae3',
  'Armored Core': 'armoredcore ac3 ac6for',
  'Azure Dreams': 'ad adgbc',
  'Baldur\'s Gate': 'bg bg2 bg3 bg3tot bgt',
  'Banjo-Kazooie': 'bk banjotooie',
  'Blasphemous': 'blasphemous blasphemous2',
  'Bomberman': 'b64 b64tsa bh blt2 bq bt hodbt',
  'Borderlands': 'b2 btps',
  'Bravely': 'bd bd2 bsel',
  'Breath of Fire': 'bof bof2 bof3',
  'Bubble Bobble': 'bubblebobble pb4',
  'Burger Shop': 'burgershop bs2',
  'Castlevania': 'cv64 cv2sq cv3dc aos cotm cod dos hod hodbt loi clod clos ooe por sotn scv4',
  'Celeste': 'celeste c64fm celesteclassic',
  'Chex Quest': 'cq cq3',
  'Civilization': 'c4 c4c c5 c6 c-evo',
  'Command & Conquer': 'ccmo ccr',
  'Commander Keen': 'ckigg ckiotv',
  'Contra': 'contra sc',
  'Crash Bandicoot': 'cb cb2csb cb3w cbnst cbtwoc crashbash cnk cttr ctr twinsanity',
  'Dark Cloud': 'dc1 dc2',
  'Dark Souls': 'ds1 ds2sotfs ds3 dsr',
  'Dead Rising': 'dr1 dr2otr drdr',
  'Diablo': 'd2 d2r',
  'Digimon': 'dscs dsts digimonworld dmw2 dmw3 dwdd',
  'Divinity': 'dos2 dos2de',
  'Donkey Kong': 'dk dk64 dkc dkc2 dkc3 dkcr dkr',
  'Doom': 'doom doom2 doometernal fd uzdoom',
  'Dragon Ball Z': 'dbzb3 dbzbt2',
  'Dragon Quest': 'dq12 dq3h2d dq3tsossnes dq8jck3ds dq9 dqmj dqmj2 dw dw2 dw3 dw4 dwm2',
  'Dragon\'s Dogma': 'dd2 ddda',
  'EarthBound': 'earthbound eb m3',
  'Elden Ring': 'er ern',
  'Ender Lilies': 'elqotk embitm',
  'Fable': 'ftlc fa',
  'Factorio': 'factorio fp',
  'Fallout': 'f4 fnv',
  'Final Fantasy': 'ff ff1psp ff1&2dos ff2 ff3 ff4 ff5 ff5a ff5cd ff6 bnw ff7 ff8 ff9 ff10 ff10hr ffx2hr ff12 ff13 ff132 lrff13 ffmq ffr fft ffta ffta2gotr',
  'Fire Emblem': 'fe4 fe5 fe6 fe7 fe8 fe9 fe10 fe11 fe12 fe13 fe14 fe16 fe17',
  'Five Nights at Freddy\'s': 'fnafp fnafw ffps ucn',
  'Fossil Fighters': 'fossilfighters fossilfighterschampions',
  'Golden Sun': 'gs gstla',
  'Golf': 'golf notg',
  'Grand Theft Auto': 'gta3 gtasa',
  'Hades': 'hades hades2',
  'Half-Life': 'hl1 hl2 hlt sco',
  'Halo': 'h3tmcc hceatcc hreatmcc',
  'Heretic': 'heretic hbh',
  'Hollow Knight': 'hk hks',
  'HuniePop': 'huniepop huniepop2 hs',
  'Inazuma Eleven': 'ie ie2 ie3toa iegcs iegg',
  'Jak and Daxter': 'jadtpl j2 j3',
  'Katamari': 'ouak wlkr',
  'Kingdom Hearts': 'kh3582d khbbsfm khddd khfm kh2fm kh3 khrcom khcom',
  'Kirby': 'ktam k64 kar katfl ksa kss kssu knidl ka kdl3',
  'La-Mulana': 'lamulana lamulanatmog lamulana2',
  'Legend of Grimrock': 'log log2',
  'LEGO': 'legobtvg legohp57 legorrmm legosw3 lswtcs',
  'Like a Dragon / Yakuza': 'ladgtmwehn ladiw ylad',
  'Lingo': 'lingo l2',
  'Lobotomy Corporation': 'lobotomycorporation lor',
  'Looney Tunes': 'bblit tbbcc tazwanted',
  'Lost Kingdoms': 'lk lk2',
  'Lufia': 'l2ac l2ow',
  'Mana': 'lom som smm',
  'Mario': 'lm mldt mlss mgtt mim mk64 mkdd mkw mpa mariosportsmix mss mt nsmbds nsmbw pm pmttyd spm smwsmw sm3dw sm64 sm64sm64 smb1 smb2 smb3 smbw smbtll smg1 smg2 sml sml26gc smo smrs smr sms smsa2 smw yi wl1',
  'Mass Effect': 'me2 me2ll',
  'MediEvil': 'medievil medievil2',
  'Mega Man': 'mm1 mm2 mm3 mm4 mm5 mm6 mm7 mm11 mmbcc mmbn1 mmbn2 mmbn3 mmbn5 mmbn6 mml mmx mmx2 mmx3 mmx4 mmx6 mm10cm mmz3 mmzx mmtww r3wmm3',
  'Metal Gear': 'mg mgs mgsmgs mgs2',
  'Metroid': 'am2r m1 m2 md mf mp mpcg mp2 mp3 mph mpo mpr mttne msr mzm mzmdf mzmss mzmsm mzmsm2 mzmwm sm smascent smcr smcryogenesis smcursed smdc smeris smescape2 smgd smhm smlw smmmr smnature smod smoxide smpb smrecovery smredesign smroj smstardust smsubversion smsj smszm smtbp smverticality smvitality smzf smz3 z1m1 z1m1z3m3',
  'Might and Magic': 'mam6 mam7',
  'Minecraft': 'minecraft minecraftdig maem mvh dapotheosis wynncraft',
  'Momodora': 'mmf mrutm',
  'Monster Hunter': 'mhfu mhr mhw',
  'NecroDancer': 'cotn rotn',
  'Need for Speed': 'nfsc tnfs',
  'Octopath Traveler': 'ot1 ot2',
  'Ori': 'oatbfdd oatwotw',
  'Pac-Man': 'pmw2 pacmanworld2rpac',
  'Parasite Eve': 'pe pe2',
  'Peggle': 'peggled pegglen',
  'Phantasy Star': 'phantasystar ps2 ps4teotm',
  'Pikmin': 'pikmin pikmin2',
  'Pinball FX': 'pfx pfx3',
  'Plants vs. Zombies': 'pvz pvsznet',
  'Pokémon': 'g1p g3 g3sr g4r g4sr g9p g7ps g7r g8p g8r g2t3 g1t5 g1t6 pkmnbr pkmnbw pkmnbw2 pkmncolosseum pkmnconquest pkmnc pkmncrystaldust pkmne pkmnfl pkmng pkmnhs pkmnmdeos pkmnmdgti pkmnmdrrt pokemonpinball pkmnprs pkmnp pokemonranger pkmnrsoa pkmnrb pkmnr pkmnsnap pkmns pkmns2 pkmntcg pkmntl pkmnxd pwpa upkmn pokepelago vf',
  'Quake': 'quake quake2',
  'Ratchet & Clank': 'rc2 rc3 rcc rcra rcsm rctoc',
  'Rayman': 'rayman2 rayman3',
  'Resident Evil': 're rer re2 re2r re3r re3m re4 re4r re5 re7',
  'Risk of Rain': 'ror ror2',
  'Rogue Legacy': 'rl rl2',
  'S.T.A.L.K.E.R.': 'ssoc stalker2hoc',
  'SaGa / Final Fantasy Legend': 'tffl ffl2 ffl3',
  'Scooby-Doo': 'sdno100f sdu',
  'shapez': 'shapez s2',
  'Shin Megami Tensei': 'smt smt3n smt5v smtsj',
  'Shining': 'sf sf2 sf3 sitd',
  'Silent Hill': 'sh2 sh3 sh4',
  'Slay the Spire': 'sts sts2',
  'Slime Rancher': 'sr sr2',
  'Sly Cooper': 'scattr s2bot s3hat',
  'Sonic the Hedgehog': 'sg sth skc s3k sonicadvance2 sa2 sadx sonicbattle scd soniccolors sdc sonicfrontiers sonicgenerations sh sonicmania srcw sonicriders srb2 sonicrush sth1991 sth2006 sthms su tmosth',
  'Soul Blazer / Illusion of Gaia / Terranigma': 'sb iog terranigma',
  'SpongeBob SquarePants': 'ssbfbb tssm',
  'Spyro': 'std s2rr syotd spyro3 saht tlosdotd',
  'Star Fox': 'sf1 sf64 sfa',
  'Star Wars': 'swe1r swjkja swjfo swdf swkotor legosw3 lswtcs',
  'SteamWorld': 'sd swd2',
  'Streets of Rage': 'sor1 sor2 sor4',
  'Super Smash Bros.': 'ssbbtse ssbm ssbu',
  'SUPERHOT': 'superhot superhotmcd',
  'System Shock': 'ss2023 ss2 secmod',
  'Tetris': 'tetris ppt',
  'The Elder Scrolls': 'tes3m openmw tes4o tes4or tes5s teso',
  'The Legend of Heroes': 'tlohtitst3 tlohtir tlohtocs tlohtocs3',
  'The Legend of Zelda': 'z1 z2 alttp alttpfs albw botw las ladx mm mm3d oot ootmq ootbijmqwt ootmm oot3d ooa oos ph ss sshd st totk tmc tww twwhd tp tphd tfoer twogr zagdx smz3 z1m1 z1m1z3m3',
  'The Talos Principle': 'ttp ttpr',
  'The World Ends with You': 'twewy ntwewy',
  'TimeSplitters': 'timesplitters2 tfp',
  'Tomb Raider': 'tr1 tr2 tr3',
  'Tony Hawk': 'thaw thps12',
  'Total War': 'rtw twrr twwh3',
  'Touhou': 'tein tfmof tkteosd tln typcb gnn bmob1bm',
  'Toy Story': 'ts2 tsr',
  'Turok': 'turok turok2 turokevo',
  'Ty the Tasmanian Tiger': 'tttthdr tttt2 tttt3',
  'Tyrian': 'tyrian opentyrian',
  'Ultima': 'u4qota u6tfp',
  'Uncharted Waters': 'uw uwnh',
  'Undertale / Deltarune': 'undertale uy deltarune',
  'Unreal': 'ug ut',
  'Wargroove': 'wargroove wargroove2',
  'Wario': 'wl1 wl3 wl4 wimm',
  'Wolfenstein': 'w3d sod',
  'X': 'x2tt x3tc',
  'XCOM': 'xeu xcom2wotc',
  'Xeno': 'xc1 xc2 xc3 xcx',
  'Yooka-Laylee': 'yl yr',
  'Ys': 'yic yo y8lod',
  'Yu-Gi-Oh!': 'ygo5dsawct2009 ygo5dwc2010roa ygo5dwc2011otn ygocmc ygoddm ygofm ygogxda ygolotdle ygotdotr ygoumw2006 ygowc2008'
};

// Game id → its series, in one string
function seriesById() {
  const byId = new Map();
  for (const [name, ids] of Object.entries(SERIES)) {
    for (const id of ids.split(' ')) byId.set(id, [...(byId.get(id) || []), name]);
  }
  return new Map([...byId].map(([id, names]) => [id, names.join('; ')]));
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const byId = seriesById();
  await connectDB();
  const games = await Game.find({}).select('id name series').lean();
  const known = new Set(games.map(game => game.id));

  const missing = [...byId.keys()].filter(id => !known.has(id));
  if (missing.length) console.log(`⚠️ Absents de la base, ignorés : ${missing.join(', ')}`);

  const changes = games
    .map(game => ({ id: game.id, name: game.name, before: game.series || null, after: byId.get(game.id) || listedSeries(game.series, Object.keys(SERIES)) }))
    .filter(change => change.before !== change.after);
  for (const change of changes) {
    console.log(`  ${change.id} (${change.name}) : ${JSON.stringify(change.before)} → ${JSON.stringify(change.after)}`);
  }
  console.log(`\n${games.length} jeux, ${byId.size} dans ${Object.keys(SERIES).length} séries ; ${changes.length} à modifier` +
    ` (${changes.filter(c => !c.before).length} ajoutées, ${changes.filter(c => !c.after).length} retirées)`);

  if (dryRun || !changes.length) {
    if (dryRun) console.log('ℹ️ Simulation (--dry-run) : rien n’est écrit');
    return mongoose.disconnect();
  }

  // The previous values, to put them back if needed
  const backup = path.join(__dirname, '..', 'tmp', `game-series-${new Date().toISOString().slice(0, 10)}.json`);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.writeFileSync(backup, JSON.stringify(Object.fromEntries(changes.map(c => [c.id, c.before])), null, 2));
  const result = await Game.bulkWrite(changes.map(({ id, after }) => ({
    updateOne: { filter: { id }, update: after ? { $set: { series: after } } : { $unset: { series: 1 } } }
  })));
  console.log(`✅ ${result.modifiedCount} jeux modifiés, anciennes valeurs dans ${path.relative(process.cwd(), backup)}`);
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch(error => {
    console.error('❌ Erreur :', error.message);
    process.exit(1);
  });
}

module.exports = { SERIES, seriesById };

/** Read the two authorities, not a second language or country registry. Sources are only called by --fresh. */
import { runTool } from './child-async.js';
import { run as runGit } from './git.js';
import { i18nStatusAt, parseStatus, readI18n } from './i18n-step.js';
import { reasonLine } from './export-at-rev.js';
import { defaultRepos } from './repos.js';

// ISO 3166-1 alpha-3 to alpha-2: ASC speaks alpha-3; the register speaks alpha-2.
// ASC also uses XKS for Kosovo (XK). This is code conversion only, not a list of markets or their availability.
const alpha2 = new Map(`ABWAW AFGAF AGOAO AIAAI ALAAX ALBAL ANDAD AREAE ARGAR ARMAM ASMAS ATAAQ ATFTF ATGAG AUSAU AUTAT
AZEAZ BDIBI BELBE BENBJ BESBQ BFABF BGDBD BGRBG BHRBH BHSBS BIHBA BLMBL BLRBY BLZBZ BMUBM BOLBO
BRABR BRBBB BRNBN BTNBT BVTBV BWABW CAFCF CANCA CCKCC CHECH CHLCL CHNCN CIVCI CMRCM CODCD COGCG
COKCK COLCO COMKM CPVCV CRICR CUBCU CUWCW CXRCX CYMKY CYPCY CZECZ DEUDE DJIDJ DMADM DNKDK DOMDO
DZADZ ECUEC EGYEG ERIER ESHEH ESPES ESTEE ETHET FINFI FJIFJ FLKFK FRAFR FROFO FSMFM GABGA GBRGB
GEOGE GGYGG GHAGH GIBGI GINGN GLPGP GMBGM GNBGW GNQGQ GRCGR GRDGD GRLGL GTMGT GUFGF GUMGU GUYGY
HKGHK HMDHM HNDHN HRVHR HTIHT HUNHU IDNID IMNIM INDIN IOTIO IRLIE IRNIR IRQIQ ISLIS ISRIL ITAIT
JAMJM JEYJE JORJO JPNJP KAZKZ KENKE KGZKG KHMKH KIRKI KNAKN KORKR KWTKW LAOLA LBNLB LBRLR LBYLY
LCALC LIELI LKALK LSOLS LTULT LUXLU LVALV MACMO MAFMF MARMA MCOMC MDAMD MDGMG MDVMV MEXMX MHLMH
MKDMK MLIML MLTMT MMRMM MNEME MNGMN MNPMP MOZMZ MRTMR MSRMS MTQMQ MUSMU MWIMW MYSMY MYTYT NAMNA
NCLNC NERNE NFKNF NGANG NICNI NIUNU NLDNL NORNO NPLNP NRUNR NZLNZ OMNOM PAKPK PANPA PCNPN PERPE
PHLPH PLWPW PNGPG POLPL PRIPR PRKKP PRTPT PRYPY PSEPS PYFPF QATQA REURE ROURO RUSRU RWARW SAUSA
SDNSD SENSN SGPSG SGSGS SHNSH SJMSJ SLBSB SLESL SLVSV SMRSM SOMSO SPMPM SRBRS SSDSS STPST SURSR
SVKSK SVNSI SWESE SWZSZ SXMSX SYCSC SYRSY TCATC TCDTD TGOTG THATH TJKTJ TKLTK TKMTM TLSTL TONTO
TTOTT TUNTN TURTR TUVTV TWNTW TZATZ UGAUG UKRUA UMIUM URYUY USAUS UZBUZ VATVA VCTVC VENVE VGBVG
VIRVI VNMVN VUTVU WLFWF WSMWS YEMYE ZAFZA ZMBZM ZWEZW XKSXK`.split(/\s+/u).map((pair) => [pair.slice(0, 3), pair.slice(3)]));

export function storefrontStatus(text) {
  let value;
  try { value = JSON.parse(text); } catch { return { error: 'printed no JSON' }; }
  if (!Array.isArray(value?.territories) || !value.territories.length) return { error: 'printed no territories' };
  const markets = {};
  for (const row of value.territories) {
    const id = alpha2.get(row?.territory);
    if (!id || typeof row.available !== 'boolean' || Object.hasOwn(markets, id)) return { error: 'printed an invalid or repeated territory' };
    markets[id] = row.available;
  }
  return { markets };
}

function gitIn(path, args) {
  const result = runGit(path, args);
  return { ...result, ok: result.status === 0 };
}

async function appReading({ env, git, status }) {
  const repoPath = defaultRepos(env).find((repo) => repo.name === 'memoro').path;
  const head = git(repoPath, ['rev-parse', '--verify', 'origin/main^{commit}']);
  if (!head.ok) return { error: `memoro origin/main: ${reasonLine(head.stderr) || 'cannot read revision'}` };
  const sha = head.stdout.trim();
  const declaration = readI18n(repoPath, { git, at: sha });
  if (!declaration) return { error: 'memoro has no .mc/i18n.json on origin/main' };
  if (declaration.error) return declaration;
  const result = await status({ repoPath, sha, status: declaration.status, git, env });
  // The declared status reader is also used by other callers; reject bad results at the boundary.
  return result.error ? result : parseStatus(JSON.stringify(result));
}

async function storefrontReading({ env, run }) {
  const result = await run('mc', ['asc', 'status', '--json'], { env, timeoutMs: 120_000, group: true });
  if (result.status !== 0 || result.error) return { error: reasonLine(result.error?.message || result.stderr) || `exit ${result.status}` };
  return storefrontStatus(result.stdout);
}

/** Each source succeeds or fails independently. A failed read does not replace the last successful one. */
export async function freshReadings({ env = process.env, git = gitIn, run = runTool, status = i18nStatusAt, now = Date.now } = {}) {
  const read = async (fn, options) => {
    try {
      const result = await fn(options);
      return { ...result, at: new Date(now()).toISOString() };
    } catch (error) { return { error: reasonLine(error.message) || 'unreachable', at: new Date(now()).toISOString() }; }
  };
  const [app, storefront] = await Promise.all([read(appReading, { env, git, status }), read(storefrontReading, { env, run })]);
  return { app, storefront };
}

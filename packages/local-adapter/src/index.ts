// M3U Parser
export { parseM3U, fetchAndParseM3U } from './m3u-parser';
export type { M3UParseResult } from './m3u-parser';

// XMLTV Parser (shared by Xtream and M3U)
export { parseXmltv, parseXmltvFull } from './xmltv-parser';
export type { XmltvProgram, XmltvChannel, XmltvParseResult } from './xmltv-parser';

// Xtream Client
export { XtreamClient, bodyHead } from './xtream-client';
export type {
  XtreamConfig,
  XtreamServerInfo,
  XtreamUserInfo,
  XtreamAuthResponse,
  XtreamVodStream,
  XtreamSeries,
} from './xtream-client';

// Node-side URL guard (installed by the data process)
export { setUrlGuard, guardedFetch } from './fetch-guard';

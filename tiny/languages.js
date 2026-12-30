// Pack names and language codes from the pinned model releases.
const speechPacks = [
  'en-ru-uk', 'en-es-it-pt', 'fr-de', 'uz', 'fa', 'en-km', 'ar', 'id-ms', 'zh',
  'tr-az', 'hi-mr-ur', 'pl-cs-sk', 'bg-sr-hr-bs-sl-mk', 'ko', 'vi',
  'nl-sv-no-da-is-af', 'ja', 'he', 'kk-ky', 'th-lo', 'my', 'bn', 'gu-bn-pa-si-or-as',
  'ta-te-kn-ml', 'hu-fi-et', 'ro-sq', 'el', 'ka-hy', 'yue', 'lt-lv', 'ku', 'tt-ba',
  'mn', 'tg', 'tk', 'am', 'be'
];
export const speechCodes = [...new Set(speechPacks.flatMap(pack => pack.split('-')))];
export const translationCodes = (
  'af am ar as az ba be bg bn bs ca cs cy da de el en es et fa fi fr gl gu he hi hr hu hy id is it ja jv ' +
  'ka kk km kn ko ku ky lo lt lv mk ml mn mr ms mt my ne nl no or pa pl ps pt ro ru si sk sl so sq sr sv ' +
  'ta te tg th tk tl tr tt uk ur uz vi yue zh'
).split(' ');

const names = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames('en', { type: 'language' }) : null;
export function languageName(code) {
  return names ? names.of(code) || code : code;
}

export function baseCode(locale) {
  const code = locale.toLowerCase().split(/[-_]/)[0];
  if (code === 'nb' || code === 'nn') return 'no';
  if (code === 'kmr' || code === 'ckb') return 'ku';
  if (code === 'iw') return 'he';
  if (code === 'fil') return 'tl';
  return code;
}

export function speechModel(locale) {
  const code = baseCode(locale);
  const pack = speechPacks.find(name => name.split('-').includes(code));
  if (!pack) throw new Error('Unsupported language "' + locale + '". Choose another language.');
  const tag = locale.toLowerCase().replace(/_/g, '-');
  let lang = code;
  if (code === 'zh') lang = /^zh-(hant|tw|hk|mo)/.test(tag) ? 'zh-Hant' : 'zh-Hans';
  if (code === 'no') lang = /^(nn|no-nynorsk)/.test(tag) ? 'no-Nynorsk' : 'no-Bokmål';
  if (code === 'ku') lang = /^(ckb|ku-(sorani|arab))/.test(tag) ? 'ku-Sorani' : 'ku-Kurmanji';
  if (code === 'sr' && tag.startsWith('sr-latn')) lang = 'sr_latn';
  if (code === 'uz') lang = tag.startsWith('uz-cyrl') ? 'uz-Cyrl' : 'uz-Latn';
  if (/^(hi-deva|mr-deva|ja-hira|ja-kana|ar-(eg|iq|ma|dz|tn|ly|sd|ye|mr|gulf|levantine))$/.test(tag)) lang = tag;
  return { file: pack + '.tzf', lang };
}

/** The letters from 128 on that DOS used in Western Europe: browsers do not know them. */
const DOS = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0";
/** The letters of some bytes. What is cut at the end of a sample is left out. */
const lettersIn = (bytes: Uint8Array, charset: string, stream = false): string =>
  (charset === "ibm850" ? new TextDecoder("latin1").decode(bytes).replace(/[^\x00-\x7f]/g, (_, at: number) => DOS[bytes[at]! - 128]!) : new TextDecoder(charset).decode(bytes, { stream }));

/** A writing, the encodings that old programs gave it, and its letters. */
interface Writing { name: string; charsets: string[]; often: Set<string>; usual: Set<string> }

const lettersOf = (charset: string, leads: [number, number], trails: [number, number][]): Set<string> => {
  const pairs: number[] = [];
  for (let lead = leads[0]; lead <= leads[1]; lead++) for (const [first, last] of trails) for (let trail = first; trail <= last; trail++) pairs.push(lead, trail);
  return new Set(new TextDecoder(charset).decode(Uint8Array.from(pairs)));
};
const range = (first: number, last: number): string => String.fromCodePoint(...Array.from({ length: last - first + 1 }, (_, index) => first + index));

const SIGNS = "’‘“”„‚‹›«»–—…•°€£§©®™·¡¿ºª²³µ½¼¾×±\u00a0";
/** Asian texts have their own signs, as wide as their letters. */
const WIDE = `　、。・「」『』【】《》〈〉〒〜…—“”‘’·￥￦※○●◎△▲□■☆★→${range(0xff01, 0xff5e)}`;
const latin = (name: string, charset: string, letters: string): Writing => ({ name, charsets: [charset], often: new Set(letters + letters.toUpperCase() + SIGNS), usual: new Set() });
const alphabet = (name: string, charsets: string[], often: string, usual: string): Writing => ({ name, charsets, often: new Set(often + often.toUpperCase()), usual: new Set(usual + usual.toUpperCase() + SIGNS) });

const WESTERN = ["àâæçéèêëîïôœùûüÿ", "áéíñóúü", "áàâãçéêíóôõúü", "äöüßé", "àèéìíîòóù", "æøåéäöü", "äöõüšž", "áéíóúýþæöð", "àçèéíïòóúü", "ëïéèöüáóçêû"];

/** The first of two that fit as well is chosen: Western files are the most usual. */
function writings(): Writing[] {
  const all = [
    ...WESTERN.map((letters) => latin("Western", "windows-1252", letters)),
    { ...latin("Western", "windows-1252", ""), usual: new Set(range(0xc0, 0xff)) }, // several languages in a file
    ...["ąćęłńóśźż", "áčďéěíňóřšťúůýž", "áäčďéíĺľňóôŕšťúýž", "áéíóöőúüű", "ăâîşţ", "čćđšž"].map((letters) => latin("Central European", "windows-1250", letters)),
    { ...latin("Central European", "windows-1250", ""), usual: new Set("ąćęłńóśźżáčďéěíňřšťúůýžäĺľôŕöőüűăâîşţđçëŁŚŻŹĆŃČŘŠŽĎŤŇÁÉÍÓÚÝÖŐÜŰÄŢŞĐ") },
    { ...latin("Turkish", "windows-1254", "çğıöşüİ"), usual: new Set("âîûÂÎÛ") },
    ...["ąčęėįšųūž", "āčēģīķļņšūž"].map((letters) => latin("Baltic", "windows-1257", letters)),
    alphabet("Hebrew", ["windows-1255"], "יוהלאתרבשםן", `מנעחדקפסטגכזצךףץ₪${range(0x5b0, 0x5c2)}`),
    alphabet("Cyrillic", ["windows-1251", "koi8-u", "ibm866"], "оеаинтсрвлк", "мдпуіяыьгзбчйхжшюцщэфъёїєґўјљњћџђѓќѕ№"),
    alphabet("Greek", ["windows-1253"], "αοιετσνηυρπκλάέήίό", "μωςθγδβχφξζψύώϊϋΐΰ"),
    alphabet("Arabic", ["windows-1256"], "اليمنةرتبدسعو", `فقكحجهشصطخزضذثغأإآىئءؤظپچژگک،؛؟ـ${range(0x64b, 0x652)}`),
    alphabet("Thai", ["windows-874"], "านรอกเงมยลวดทสตบะัิีุ่้", "ปหคจพชขใไืู็์แโำฃฅฆฉซฌญฎฏฐฑฒณถธผฝภฬศษฮฤฯๆ๊๋฿๐๑๒๓๔๕๖๗๘๙"),
    { name: "Korean", charsets: ["euc-kr"], often: new Set("이다는에의가을를은고하지로사기한도인리어시서스정자대나아해그일부전제수여안보라주장관계상성비공신원구동만치과와무소문경진용김박최월년호명번합금액제품격량단위름주소전화날짜목록개"), usual: new Set([...lettersOf("euc-kr", [0xb0, 0xc8], [[0xa1, 0xfe]]), ...WIDE]) },
    { name: "Japanese", charsets: ["shift_jis"], often: new Set(`${range(0x3041, 0x3093)}${range(0x30a1, 0x30f6)}ー々氏名住所電話番号商品価格数量円年月日金額合計会社株式御中様県市区町村部課備考個単価税込東京大阪`), usual: new Set([...lettersOf("shift_jis", [0x88, 0x97], [[0x40, 0x7e], [0x80, 0xfc]]), ...WIDE, ...range(0xff66, 0xff9f)]) },
    { name: "Simplified Chinese", charsets: ["gb18030"], often: new Set("的一是不了在人有我他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可里后小么心多天而能好都然没日于起还发成事只作当想看文无开手用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东政海口使教西再平真听世气信北少关并内加化由却代军产入先山五太水万市价格数量金额单位姓称地址编号商品合计备注期性别龄职务员工资备用苹果元总王李张刘陈杨赵黄周吴徐孙胡朱林何郭马罗梁宋郑谢韩唐冯董程曹袁邓许傅沈曾彭吕伟北京上海广州"), usual: new Set([...lettersOf("gbk", [0xb0, 0xd7], [[0xa1, 0xfe]]), ...WIDE]) },
    { name: "Traditional Chinese", charsets: ["big5"], often: new Set("的一是不了在人有我他這中大來上國個到說們為子和你地出道也時年得就那要下以生會自著去之過家學對可里後小麼心多天而能好都然沒日於起還發成事只作當想看文無開手用主行方又如前所本見經頭面公同三已老從動兩長知民樣現分將外但身些與高意進把法此實回二理美點月明其種聲全工己話兒者向情部正名定女問力機給等幾很業最間新什打便位因重被走電四第門相次東政海口使教西再平真聽世氣信北少關並內加化由卻代軍產入先山五太水萬市價格數量金額單位姓稱址編號商品合計備註期性別齡職務員資元總王李張劉陳楊趙黃周吳徐孫胡朱林何郭馬羅梁宋鄭謝韓唐馮董程曹袁鄧許傅沈曾彭呂偉臺北高雄香港"), usual: new Set([...lettersOf("big5", [0xa4, 0xc6], [[0x40, 0x7e], [0xa1, 0xfe]]), ...WIDE]) },
  ];
  const old = ["ibm850", "macintosh"].flatMap((charset) => WESTERN.map((letters) => latin("Western", charset, letters)));
  // Its two bytes for the small letters are Chinese in other encodings, that are more usual.
  return [...all, { ...all.find(({ name }) => name === "Japanese")!, charsets: ["euc-jp"] }, ...old];
}

/** Signs of the West beside what they never touch, as the third of five letters: a unit follows µ, a digit comes before ¼, and few letters follow œ. */
const NEVER = [
  /^..µ[^mgslLAVWFJΩ]/u, /^.[^\d\s(][¼½¾]/u, /^..[²³][^\x00-\x7f]/u, /^.\p{L}[‚•]/u, /^.\p{L}[‹›„™§]\p{Ll}/u, /^\p{Ll}{2}[–—][no]\P{L}/u,
  /^..[œŒ][^cdilnstuCDILNSTU]/u, /^.[^cC][œŒ][lL]/u,
];
/** What few Western words have, while those of the East of Europe, of Asia, of DOS or of the Mac do. */
const DOUBTFUL = [
  /[þð]/iu, /[šž]/iu, /õ(?!e)/iu, /ñ(?![aeiouáéíóú])/iu, /[ìòù]\p{L}/iu, /[yi]æ/iu, /[ay]è/iu, /œ(?![uidst]|cu|l|no)/iu, /ê[dkzgbw]|iê(?!\p{L})/iu, /(?<![obrsldmcfp])û/iu, /ã(?![oei])/iu, /\p{L}¹|\p{L}{2}(?<!\b[kcdhm]m)³/iu,
  /\p{L}[¢-¿‚„†‡ˆ‰‹›“”•™€]\p{Ll}/u, /(?<!\p{L})[b-z][–—]\p{L}|\p{L}[–—][b-z](?!\p{L})/u, /^[^«]*»\p{L}/u, /[Ÿ€™]\p{Ll}/u,
  /(?<!\p{L})[À-ÿŒœŠšŽž]{2,}(?!\p{L})/u, /[¢¤¦¨¬¯´¶¸¹¼½¾²³µ][^\x00-\x7f]|[^\x00-\x7f][¢¤¦¨¬¯´¶¸¹¼½¾²³µ]/u,
];
const FEW = 5; // letters besides the English ones

/** From 0 to 1: how much the letters of a text, besides the English ones, look like those of a writing. */
function likeness(text: string, { name, often, usual }: Writing, charset: string): number {
  const isOld = /^(ibm850|macintosh)$/.test(charset);
  let [sum, count, run] = [0, 0, 0];
  let before = "";
  const letters = [...text];
  const isLatin = /^(Western|Central|Turkish|Baltic)/.test(name);
  const isAlphabet = /^(Cyrillic|Greek|Hebrew|Arabic|Thai)/.test(name);
  for (const [index, letter] of letters.entries()) {
    if (letter < "\x80") { run = 0; before = letter; continue; }
    run++;
    count++;
    const isCapital = letter !== letter.toLowerCase();
    let worth = often.has(letter) ? 1 : usual.has(letter) ? 0.7 : /[\x80-\x9f\ufffd]/.test(letter) ? -3 : isLatin || isAlphabet ? -0.5 : 0;
    // Accents stand among plain letters: many in a row are the letters of something else.
    if (isLatin && run > 2) worth *= 0.8;
    if (/[“‘„]/.test(letter) && /[a-z]/i.test(before) || /[”]/.test(letter) && /[a-z]/i.test(letters[index + 1] ?? "")) worth = 0;
    if (isLatin && (/[¿¡]/.test(letter) && /[^\s(“"«]/.test(before) || /[²³ºª£¼¾]/.test(letter) && /\p{L}/u.test(letters[index + 1] ?? ""))) worth = 0;
    const around = [-2, -1, 0, 1, 2].map((step) => letters[index + step] ?? " ").join("");
    if (isOld && !/\p{L}/u.test(letter)) worth = Math.min(worth, 0.7);
    // An accent of DOS or of the Mac is often the end of a wide letter of Asia, before any sign or capital.
    if (isOld && letter !== letter.toUpperCase() && /[A-Z@[-`{-~]/.test(letters[index + 1] ?? "")) worth = 0;
    if (isOld && /^..(?:ù\p{L}|û[aeiou])/iu.test(around)) worth = 0;
    if (isLatin && !isOld && NEVER.some((never) => never.test(around))) worth = 0;
    // These two are letters of Iceland, or more often those of Turkey in the wrong encoding.
    if (name === "Western" && (letter === "ý" || letter === "Ý" || (letter === "þ" && /[a-zý]/i.test(before)))) worth *= 0.9;
    // A capital follows a small letter in no language, a vowel or a tone of Thai always follows a letter.
    if (isCapital && before !== before.toUpperCase()) worth = 0;
    else if (isCapital && !isLatin) worth *= 0.98;
    // One word is not written with two alphabets.
    if (isAlphabet && /[a-z]/i.test(before + (letters[index + 1] ?? ""))) worth = 0;
    if (/[ัิ-ฺ็-๎]/.test(letter) && !/[ก-ฮัิ-ฺ็-๎]/.test(before)) worth = -1;
    if (/[เ-ไ]/.test(before) && !/[ก-ฮ]/.test(letter)) worth = -1;
    sum += worth;
    before = letter;
  }
  return count ? sum / count : 1;
}

/** The encoding that the first two bytes tell. */
const markOf = (bytes: Uint8Array): string | undefined => (bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : undefined);

/** Which encoding a text has, and what to tell when it had to be guessed. */
export function encodingOf(bytes: Uint8Array): { charset: string; notes: string[] } {
  const marked = markOf(bytes);
  if (marked) return { charset: marked, notes: [] };
  const text = new TextDecoder().decode(bytes);
  if (text.includes("\x1b$B")) return { charset: "iso-2022-jp", notes: [] };
  const lost = text.match(/\ufffd/g)?.length ?? 0;
  // A few damaged letters do not make another encoding.
  if (!lost || (text.match(/[^\x00-\x7f\ufffd]/g)?.length ?? 0) > lost * 20) return { charset: "utf-8", notes: [] };
  const sample = sampleOf(bytes);
  let best = { charset: "windows-1252", name: "Western", score: 0 };
  for (const writing of writings()) for (const charset of writing.charsets) {
    const score = likeness(lettersIn(sample, charset, true), writing, charset);
    if (score > best.score + 1e-9) best = { charset, name: writing.name, score };
  }
  const { charset, name, score } = best;
  const found = lettersIn(sample, charset, true);
  const isFew = (found.match(/[^\x00-\x7f]/gu)?.length ?? 0) <= FEW;
  if (charset === "windows-1252" && score > 0.65 && !(isFew && DOUBTFUL.some((doubtful) => doubtful.test(found)))) return { charset, notes: [] };
  return { charset, notes: [`${isFew ? "The file has too few letters to tell for sure how they are written" : "The file does not say how its letters are written"}, so they were read as ${name} (${charset}). If they look wrong, choose another encoding, or save the file as UTF-8.`] };
}

/** The lines that have other letters than the English ones, up to 20,000 bytes. */
function sampleOf(bytes: Uint8Array): Uint8Array {
  const sample: number[] = [];
  for (let start = 0; start < bytes.length && sample.length < 20000;) {
    const end = bytes.indexOf(10, start) + 1 || bytes.length;
    const line = bytes.subarray(start, Math.min(end, start + 20000));
    if (line.some((byte) => byte > 127)) sample.push(...line);
    start = end;
  }
  return Uint8Array.from(sample);
}

/** The text of a file, in the encoding that it names, or that it seems to have. */
export const decodeText = (bytes: Uint8Array, charset?: string): string => lettersIn(bytes, markOf(bytes) ?? charset ?? encodingOf(bytes).charset);

/** The text of a file that never names its encoding, unless the person did, and what to tell when it had to be guessed. */
export function readText(bytes: Uint8Array, asked: unknown = "auto"): { text: string; notes: string[] } {
  if (asked !== "auto") return { text: decodeText(bytes, String(asked)), notes: [] };
  const { charset, notes } = encodingOf(bytes);
  return { text: decodeText(bytes, charset), notes };
}

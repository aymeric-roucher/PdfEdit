import { entries, type Obj } from "../ops/objects";

/** What the PDF standard has for each kind of part, less what only tells who made it. Programs add entries of their own, which no reader shows. */
const set = (names: string): Set<string> => new Set(names.split(" "));
const STREAM = "Length Filter DecodeParms F FFilter FDecodeParms DL";
const KNOWN = {
  root: set("Type Version Extensions Pages PageLabels Names Dests ViewerPreferences PageLayout PageMode Outlines Threads OpenAction AA URI AcroForm Metadata StructTreeRoot MarkInfo Lang OutputIntents OCProperties Perms Requirements Collection NeedsRendering DSS AF DPartRoot"),
  page: set("Type Parent LastModified Resources MediaBox CropBox BleedBox TrimBox ArtBox BoxColorInfo Contents Rotate Group Thumb B Dur Trans Annots AA Metadata PieceInfo StructParents Tabs TemplateInstantiated PresSteps UserUnit VP AF OutputIntents DPart"),
  pages: set("Type Parent Kids Count Resources MediaBox CropBox Rotate"),
  drawing: set(`Type Subtype FormType BBox Matrix Resources Group Metadata PieceInfo StructParent StructParents OC Measure PtData AF ${STREAM}`),
  picture: set(`Type Subtype Width Height ColorSpace BitsPerComponent Intent ImageMask Mask Decode Interpolate Alternates SMask SMaskInData Matte Metadata StructParent OC Measure PtData AF ${STREAM}`),
  pattern: set(`Type PatternType PaintType TilingType BBox XStep YStep Resources Matrix Shading ExtGState Metadata ${STREAM}`),
  // Comments of every kind, links, and fields, which are often the same object as what shows them.
  comment: set("Type Subtype Rect Contents P M F AP AS Border C StructParent OC AF ca CA BM Lang T Popup RC CreationDate IRT Subj RT IT ExData Open Name State StateModel A Dest H QuadPoints BS DA Q DS CL BE RD LE L IC LL LLE Cap LLO CP Measure CO Vertices Path InkList RO OverlayText Repeat Sound Movie FS MK AA Parent FT Kids TU TM Ff V DV Opt MaxLen TI I Lock SV RV 3DD 3DV 3DA 3DI 3DB 3DU GEO RichMediaContent RichMediaSettings FixedPrint Version AnnotStates FontFauxing"),
  font: set("Type Subtype BaseFont FirstChar LastChar Widths FontDescriptor Encoding ToUnicode FontBBox FontMatrix CharProcs Resources DescendantFonts CIDSystemInfo DW W DW2 W2 CIDToGIDMap Metadata"),
  fontFacts: set("Type FontName FontFamily FontStretch FontWeight Flags FontBBox ItalicAngle Ascent Descent Leading CapHeight XHeight StemV StemH AvgWidth MaxWidth MissingWidth FontFile FontFile2 FontFile3 CharSet Style Lang FD CIDSet"),
  graphics: set("Type LW LC LJ ML D RI OP op OPM Font BG BG2 UCR UCR2 TR TR2 HT FL SM SA BM SMask CA ca AIS TK UseBlackPtComp HTO"),
  element: set("Type S P ID Ref Pg K A C R Lang Alt E ActualText AF NS PhoneticAlphabet Phoneme"),
  bookmark: set("Title Parent Prev Next First Last Count Dest A SE C F"),
  action: set("Type S Next D SD DP URI IsMap F P B Win Mac Unix NewWindow T Sound Volume Synchronous Repeat Mix H N Flags Fields JS State PreserveRB R AN OP TA V CMD Annotation Operation"),
  layer: set("Type Name Intent Usage"),
  view: set("HideToolbar HideMenubar HideWindowUI FitWindow CenterWindow DisplayDocTitle NonFullScreenPageMode Direction ViewArea ViewClip PrintArea PrintClip PrintScaling Duplex PickTrayByPDFSize PrintPageRange NumCopies Enforce"),
  form: set("Fields NeedAppearances SigFlags CO DR DA Q XFA"),
  end: set("Size Prev Root Encrypt Info ID XRefStm Type W Index Length Filter DecodeParms"),
  mark: set("Type Subtype BBox Attached MCID Lang ActualText Alt E"),
};
export type Kind = keyof typeof KNOWN;

/** What a part is, when it says so. */
export function kindOf(object: Obj): Kind | null {
  const type = object.get("Type").toString(), kind = object.get("Subtype").toString();
  if (object.isStream()) return kind === "/Form" ? "drawing" : kind === "/Image" ? "picture" : object.get("PatternType").isNumber() ? "pattern" : null;
  if (object.get("Rect").isArray() && object.get("Subtype").isName()) return "comment";
  const named: Record<string, Kind> = { "/Catalog": "root", "/Page": "page", "/Pages": "pages", "/Font": "font", "/FontDescriptor": "fontFacts", "/ExtGState": "graphics", "/StructElem": "element", "/Action": "action", "/OCG": "layer" };
  if (named[type]) return named[type];
  if (object.get("PatternType").isNumber()) return "pattern";
  if (object.get("Title").isString() && object.get("Parent").isDictionary()) return "bookmark";
  // The kind of an element and of an action is not always written.
  if (object.get("S").isName() && object.get("P").isDictionary() && !object.get("P", "S").isNull()) return "element";
  if (/^\/(GoTo|GoToR|GoToE|URI|Launch|Named|JavaScript|SubmitForm|ResetForm|ImportData|Hide|SetOCGState|Rendition|Thread|Sound|Movie|Trans|GoTo3DView|RichMediaExecute)$/.test(object.get("S").toString())) return "action";
  return null;
}

/** Takes away the entries that the standard does not have for this kind of part. Returns how many there were. */
export function forgetUnknown(object: Obj, kind: Kind): number {
  const others = entries(object).filter(([key]) => !KNOWN[kind].has(key));
  for (const [key] of others) object.delete(key);
  return others.length;
}

/** The same for the entries of a mark that is written among the instructions of a page. */
export const isKnownMark = (key: string): boolean => KNOWN.mark.has(key);

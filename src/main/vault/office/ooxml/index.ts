/**
 * Public barrel for the zero-dependency OOXML ZIP + XML foundation.
 */

export {
  ZIP_COMPRESSION_DEFLATE,
  ZIP_COMPRESSION_STORE,
  ZipArchive,
  ZipError,
  type ZipCompressionMethod,
  type ZipEntryInfo,
  type ZipReadOptions,
  type ZipWriteEntryOptions,
  normalizeZipPath
} from './zip'

export {
  XmlError,
  type ParseXmlOptions,
  type SerializeXmlOptions,
  type XmlAttrs,
  type XmlAttrValue,
  type XmlChildInput,
  type XmlElement,
  type XmlNode,
  type XmlText,
  childElements,
  decodeXmlEntities,
  el,
  escapeXmlAttr,
  escapeXmlText,
  findChild,
  findChildren,
  findDescendant,
  findDescendants,
  getAttr,
  getLocalName,
  getText,
  isElement,
  isText,
  parseXml,
  serializeXml,
  text
} from './xml'

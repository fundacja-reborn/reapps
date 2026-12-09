/**
 * Tag colors are rendered as raw CSS values: TagChip, TagPicker and the tag
 * dots in the sidebar and the mobile list put the color into a `style`
 * attribute. Folder and note colors are keys into a closed palette rendered
 * through classes, so an unknown key there just shows the default; a tag color
 * is used as written. Once a portable backup or another client wrote it, the
 * decrypted value is not ours, so it must be checked before it reaches a style
 * (audit 015 N7).
 *
 * The check is the pattern of `TagDecryptedSchema.color` (`#rrggbb`, any
 * case): every color the palette offers (`TAG_COLORS`) passes, and nothing that
 * could close the declaration or add another one does.
 */
import { schemas } from '@reborn/types';

const tagColorSchema = schemas.TagDecryptedSchema.shape.color;

/** The tag color a UI may render, or `undefined` (no color) for anything else. */
export function readTagColor(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  return tagColorSchema.safeParse(value).success ? value : undefined;
}

import { type VariantProps, tv } from "tailwind-variants";

export const alertVariants = tv({
	// With an icon, the text moves aside on the alert's own padding (1rem +
	// 1.75rem), not on "every child after the svg": a `svg ~ *` selector made
	// Chromium restyle every following sibling of any element changed
	// anywhere in the page - 120 ms per edit in the preview of a note with
	// 2800 blocks (long notes, 2026-12-13). Tailwind reads comments too:
	// never write such a class out here.
	base: "[&>svg]:text-foreground relative w-full rounded-lg border p-4 [&>svg]:absolute [&>svg]:inset-s-4 [&>svg]:top-4 [&:has(>svg)]:ps-11",
	variants: {
		variant: {
			default: "bg-background text-foreground",
			destructive:
				"border-destructive/50 text-destructive dark:border-destructive [&>svg]:text-destructive",
		},
	},
	defaultVariants: {
		variant: "default",
	},
});

export type AlertVariant = VariantProps<typeof alertVariants>["variant"];

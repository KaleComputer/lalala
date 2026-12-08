// lucide-react's per-icon modules (no types of their own): each exports its shape as __iconNode.
declare module "lucide-react/dist/esm/icons/*.js" {
  export const __iconNode: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>;
}

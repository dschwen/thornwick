/**
 * Render layers. Layer 0 is everything the main camera sees. Shadow cameras also see
 * SHADOW_PROXY_LAYER: cheap stand-ins that cast shadows for detailed meshes which do not
 * (near trees cast through their LOD1 mesh; DESIGN.md §20 triangle budget).
 */
export const SHADOW_PROXY_LAYER = 3;

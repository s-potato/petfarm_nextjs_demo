'use client';
// The overlay, on every page of the site. It talks to this app's API (/api/v1/…) and draws its art from
// /petfarm-assets/ (copied from @petfarm/assets).
import { PetFarmOverlay } from '@petfarm/react';

export function Farm() {
  return <PetFarmOverlay server="/api" assetBaseUrl="/petfarm-assets/" />;
}

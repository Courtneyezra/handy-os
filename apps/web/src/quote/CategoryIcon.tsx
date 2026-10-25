/**
 * A job category's mark on a quote line or a gift tile: the old app's per-category icon
 * (handyservices-app `CATEGORY_DEFAULT_ICON`), from the same lucide set. A category without its
 * own mark gets the wrench, as there.
 */
import type { JobCategory } from '@handy-os/contracts';
import {
  Armchair,
  Bath,
  Blinds,
  BrickWall,
  CookingPot,
  DoorOpen,
  Droplet,
  Droplets,
  Fence,
  Grid3X3,
  Hammer,
  Layers,
  Library,
  Lock,
  Package,
  Paintbrush,
  Plug,
  Ruler,
  ShowerHead,
  Sprout,
  Trash2,
  Tv,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

const ICONS: Record<JobCategory, LucideIcon> = {
  general_fixing: Hammer,
  flat_pack: Package,
  tv_mounting: Tv,
  carpentry: Ruler,
  plumbing_minor: Wrench,
  electrical_minor: Plug,
  painting: Paintbrush,
  tiling: Grid3X3,
  plastering: BrickWall,
  lock_change: Lock,
  guttering: Droplets,
  pressure_washing: Droplet,
  fencing: Fence,
  garden_maintenance: Sprout,
  bathroom_fitting: Bath,
  kitchen_fitting: CookingPot,
  door_fitting: DoorOpen,
  flooring: Layers,
  curtain_blinds: Blinds,
  silicone_sealant: ShowerHead,
  shelving: Library,
  furniture_repair: Armchair,
  waste_removal: Trash2,
  other: Wrench,
};

export function categoryIcon(category?: JobCategory): LucideIcon {
  return (category && ICONS[category]) || Wrench;
}

export function CategoryIcon({
  category,
  className = 'w-4 h-4',
  strokeWidth,
}: {
  category?: JobCategory;
  className?: string;
  strokeWidth?: number;
}) {
  const Icon = categoryIcon(category);
  return <Icon className={className} aria-hidden="true" {...(strokeWidth ? { strokeWidth } : {})} />;
}

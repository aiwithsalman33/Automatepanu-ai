import {
  AlignLeft,
  Calendar,
  CheckSquare,
  CircleDot,
  Clock,
  EyeOff,
  FileUp,
  Hash,
  Heading,
  Mail,
  Phone,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  SquareChevronDown,
  Text,
  Type,
  type LucideIcon,
} from 'lucide-react'
import type { FieldType } from '@/lib/forms/schema'

export const FIELD_ICONS: Record<FieldType, LucideIcon> = {
  short_text: Type,
  paragraph: AlignLeft,
  email: Mail,
  phone: Phone,
  number: Hash,
  date: Calendar,
  time: Clock,
  dropdown: SquareChevronDown,
  multiple_choice: CircleDot,
  checkboxes: CheckSquare,
  linear_scale: SlidersHorizontal,
  rating: Star,
  file_upload: FileUp,
  consent: ShieldCheck,
  heading: Heading,
  description: Text,
  hidden: EyeOff,
}

/** The builder palette, grouped (keys under Forms.editor.palette). */
export const PALETTE: { group: string; types: FieldType[] }[] = [
  { group: 'contact', types: ['short_text', 'phone', 'email'] },
  { group: 'text', types: ['paragraph', 'number', 'date', 'time'] },
  { group: 'choice', types: ['dropdown', 'multiple_choice', 'checkboxes'] },
  { group: 'scale', types: ['linear_scale', 'rating'] },
  { group: 'other', types: ['file_upload', 'consent', 'hidden'] },
  { group: 'layout', types: ['heading', 'description'] },
]


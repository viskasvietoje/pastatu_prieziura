type IconProps = { className?: string };

const base = (path: string) => function Icon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      // A bare <svg> with only a viewBox has no intrinsic size, so without
      // an explicit fallback here, browsers either default it to 300x150
      // or collapse it to 0 depending on context (flex button vs table
      // cell). Any more specific CSS rule (e.g. ".nav svg") still wins
      // over this width/height attribute default.
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <g dangerouslySetInnerHTML={{ __html: path }} />
    </svg>
  );
};

export const OverviewIcon = base(
  '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'
);
export const ObjectsIcon = base(
  '<path d="M3 21V8l9-5v18M12 9h9v12H3M6 10v2m3-4v2m-3 5v2m3-4v2m6-3h3m-3 4h3"/>'
);
export const RoomsIcon = base('<path d="M3 10l9-7 9 7v11H3zM9 21v-8h6v8"/>');
export const ReadingsIcon = base(
  '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8v4H8zM8 15h3m2 0h3m-8 3h8"/>'
);
export const FinanceIcon = base(
  '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>'
);
export const InvoiceSendIcon = base('<path d="M4 4h16v16H4z"/><path d="m4 6 8 6 8-6"/>');
export const BankIcon = base('<path d="M3 10h18L12 4 3 10ZM5 10v8m4.7-8v8m4.6-8v8M19 10v8M3 21h18"/>');
export const TariffIcon = base('<path d="M13 3 5 14h6l-1 7 8-11h-6l1-7Z"/>');
export const SupplierIcon = base('<path d="M4 3h12l4 4v14H4zM15 3v5h5M8 12h8m-8 4h5"/>');
export const UsersIcon = base(
  '<circle cx="9" cy="7" r="3"/><path d="M2 21v-3a7 7 0 0 1 14 0v3M17 4a3 3 0 0 1 0 6m1 4a5 5 0 0 1 4 5v2"/>'
);
export const RightsIcon = base(
  '<path d="M12 3l8 3v6c0 5-4 8-8 10-4-2-8-5-8-10V6zM8 12l3 3 5-6"/>'
);
export const PlusIcon = base('<path d="M12 5v14M5 12h14"/>');
export const CloseIcon = base('<path d="M6 6l12 12M18 6 6 18"/>');
export const EditIcon = base('<path d="M16.5 3.5 20 7l-11 11H5v-4L16.5 3.5Z"/>');
export const TrashIcon = base('<path d="M5 7h14M9 7V5h6v2M7 7l1 13h8l1-13"/>');
export const UploadIcon = base('<path d="M12 15V4M7 9l5-5 5 5M5 15v4h14v-4"/>');
export const SortIcon = base('<path d="M8 15 12 19 16 15M8 9 12 5 16 9"/>');
export const SortUpIcon = base('<path d="M6 15 12 9 18 15"/>');
export const SortDownIcon = base('<path d="M6 9 12 15 18 9"/>');
export const LogoutIcon = base(
  '<path d="M10 17 15 12 10 7M15 12H3M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/>'
);
export const AdminIcon = base(
  '<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Z"/><path d="M9 12h6M9 15.5h4M9 8.5h6"/>'
);
export const SearchIcon = base('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>');
export const CalendarIcon = base('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4m8-4v4"/>');
export const ChevronLeftIcon = base('<path d="M15 6 9 12l6 6"/>');
export const ChevronRightIcon = base('<path d="m9 6 6 6-6 6"/>');
export const ChevronDownIcon = base('<path d="m6 9 6 6 6-6"/>');

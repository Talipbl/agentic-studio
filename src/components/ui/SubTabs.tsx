export interface SubTabItem<T extends string = string> {
  id: T;
  label: string;
  count?: number;
  icon?: string;
}

interface SubTabsProps<T extends string> {
  items: SubTabItem<T>[];
  activeId: T;
  onChange: (id: T) => void;
}

export function SubTabs<T extends string>({
  items,
  activeId,
  onChange,
}: SubTabsProps<T>) {
  return (
    <nav className="ui-subtabs" role="tablist">
      {items.map((item) => {
        const active = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`ui-subtab ${active ? "active" : ""}`}
            onClick={() => onChange(item.id)}
          >
            {item.icon && <span aria-hidden="true">{item.icon}</span>}
            <span>{item.label}</span>
            {typeof item.count === "number" && (
              <span className="ui-subtab-count">{item.count}</span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

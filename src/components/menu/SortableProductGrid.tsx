import { ReactNode, useMemo } from "react";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  TouchSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  rectSortingStrategy,
  useSortable,
  arrayMove,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";

interface SortableProductGridProps {
  items: Array<{ id: string }>;
  onReorder: (orderedIds: string[]) => void;
  renderItem: (item: any) => ReactNode;
  enabled: boolean;
  /** Grade customizada (ex.: Somente PDV em 2 colunas no mobile).
   *  Sem a prop, mantém a grade histórica do delivery. */
  gridClassName?: string;
}

const DEFAULT_GRID = "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3";

export const SortableProductGrid = ({ items, onReorder, renderItem, enabled, gridClassName = DEFAULT_GRID }: SortableProductGridProps) => {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const ids = useMemo(() => items.map((i) => i.id), [items]);

  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIdx = ids.indexOf(String(active.id));
    const newIdx = ids.indexOf(String(over.id));
    if (oldIdx === -1 || newIdx === -1) return;
    onReorder(arrayMove(ids, oldIdx, newIdx));
  };

  if (!enabled) {
    return (
      <div className={gridClassName}>
        {items.map((it) => (
          <div key={it.id} className="min-w-0">{renderItem(it)}</div>
        ))}
      </div>
    );
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={ids} strategy={rectSortingStrategy}>
        <div className={gridClassName}>
          {items.map((it) => (
            <SortableItem key={it.id} id={it.id}>{renderItem(it)}</SortableItem>
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
};

const SortableItem = ({ id, children }: { id: string; children: ReactNode }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 30 : undefined,
    opacity: isDragging ? 0.85 : 1,
  };
  return (
    <div ref={setNodeRef} style={style} className="relative group min-w-0">
      <button
        type="button"
        {...attributes}
        {...listeners}
        className="absolute -left-1 top-1/2 -translate-y-1/2 z-10 opacity-40 group-hover:opacity-100 focus:opacity-100 transition-opacity p-1 rounded bg-background/80 border border-border cursor-grab active:cursor-grabbing touch-none"
        aria-label="Arrastar para reordenar"
        title="Arrastar para reordenar"
      >
        <GripVertical className="h-4 w-4 text-muted-foreground" />
      </button>
      {children}
    </div>
  );
};

export default SortableProductGrid;
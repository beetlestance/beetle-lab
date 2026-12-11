/**
 * Three fixed sample inputs, generated in the browser and uploaded through the
 * normal input workflow. Content is deterministic so the same sample always has
 * the same hash; no backend sample catalogue exists.
 */
export type SampleId = 'users' | 'product-ids' | 'order-body';
export interface Sample {
  readonly id: SampleId;
  readonly name: string;
  /** The board's second line: rows and columns, or what the file is for. */
  readonly summary: string;
  readonly content: () => string;
}

const pad = (value: number, width: number) => String(value).padStart(width, '0');
const countries = ['DE', 'FR', 'NL', 'SE', 'ES', 'IT', 'PL', 'GB'] as const;

/** 1,000 synthetic users: id, email, name, country. */
function users(): string {
  const lines = ['id,email,name,country'];
  for (let index = 1; index <= 1000; index++) {
    const id = pad(index, 4);
    lines.push(`${index},user${id}@example.test,User ${id},${countries[index % countries.length]}`);
  }
  return `${lines.join('\n')}\n`;
}

/** 500 products: sku and a two-decimal price. */
function productIds(): string {
  const lines = ['sku,price'];
  for (let index = 1; index <= 500; index++) {
    const price = (((index * 37) % 9000) + 499) / 100;
    lines.push(`SKU-${pad(index, 5)},${price.toFixed(2)}`);
  }
  return `${lines.join('\n')}\n`;
}

/** One order request body; the placeholders read the users and products samples. */
function orderBody(): string {
  const body = { userId: '{{data.users.id}}', items: [{ sku: '{{data.products.sku}}', quantity: 1 }], currency: 'EUR' };
  return `${JSON.stringify(body, null, 2)}\n`;
}

export const samples: readonly Sample[] = [
  { id: 'users', name: 'users.csv', summary: '1,000 rows · id, email, name, country', content: users },
  { id: 'product-ids', name: 'product-ids.csv', summary: '500 rows · sku, price', content: productIds },
  {
    id: 'order-body',
    name: 'order-body.json',
    summary: 'A request body with {{data.users.id}} and {{data.products.sku}} placeholders',
    content: orderBody,
  },
];

/** First free "name-2.ext", "name-3.ext" among the listed names. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let index = 2; index < 1000; index++) {
    const candidate = `${stem}-${index}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${stem}-${Date.now()}${ext}`;
}

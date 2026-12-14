import { db, increment, isAppDatabaseError } from '@appdeploy/sdk';

const table = 'pharmacy_catalogue_index';
const id = 'storefront';
type CatalogueRevision = { id: string; revision: number; products: string[] };

export async function readCatalogueRevision(): Promise<CatalogueRevision> {
  const [row] = await db.get<CatalogueRevision>(table, [id], { consistent: true });
  return row ?? { id, revision: 0, products: [] };
}

export async function catalogueChange(product?: string) {
  let current = await readCatalogueRevision();
  if (current.revision === 0) {
    try {
      await db.tx.add(table, [{ id, revision: 1, products: [] }]);
    } catch (failure) {
      if (!isAppDatabaseError(failure) ||
          !['AppDatabaseDuplicateId', 'AppDatabaseUnknownOutcome'].includes(failure.code)) throw failure;
    }
    current = await readCatalogueRevision();
  }
  if (!current.revision) throw new Error('Catalogue index could not be initialized');
  const adding = Boolean(product && !current.products.includes(product));
  return {
    // Leave the transaction handle unconsumed until the underlying records are written.
    operation: db.tx.update(table, [{
      id, ...(adding ? { if: { revision: current.revision } } : {}),
      record: { revision: increment(1), ...(adding ? { products: [...current.products, product] } : {}) },
    }], { patch: true }),
  };
}

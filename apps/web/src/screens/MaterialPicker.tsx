/** Parts on extra work: what is on a line already, and more from the price list at its trade cost. */
import { formatPence } from '@handy-os/domain';
import { Button } from '@handy-os/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient } from '../api/hooks';

const MATERIAL_MAX = 500;
const SEARCH_MIN = 3;

/** A part with its count. Trade cost only, never a customer price. */
export interface ChosenMaterial {
  /** Absent on a part that is not on the price list. */
  skuCode?: string;
  name: string;
  /** Known for a part picked from the list here. */
  unitCostPence?: number;
  quantity: number;
}

const keyOf = (material: ChosenMaterial) => material.skuCode ?? material.name;

/** The price list searched by words. Nothing is asked until enough is typed to mean something. */
function useMaterialSearch(words: string) {
  const client = useApiClient();
  const text = words.trim();
  return useQuery({
    queryKey: ['feedMaterialSearch', text],
    queryFn: () => client.get('feedMaterialSearch', undefined, { q: text }),
    enabled: text.length >= SEARCH_MIN,
    staleTime: 60_000,
  });
}

export function MaterialPicker({
  label,
  chosen,
  onChange,
}: {
  label: string;
  chosen: readonly ChosenMaterial[];
  onChange: (next: ChosenMaterial[]) => void;
}) {
  const [words, setWords] = useState('');
  const search = useMaterialSearch(words);
  const searching = words.trim().length >= SEARCH_MIN;
  const results = (search.data?.items ?? []).filter(
    (item) => !chosen.some((material) => `sku:${material.skuCode}` === item.ref),
  );
  const setQuantity = (key: string, quantity: number) =>
    onChange(
      chosen.map((material) =>
        keyOf(material) === key
          ? { ...material, quantity: Math.min(MATERIAL_MAX, Math.max(1, quantity)) }
          : material,
      ),
    );
  return (
    <section className="hs-stack" aria-label={label}>
      <b>Materials</b>
      {chosen.length === 0 ? (
        <p className="hs-tiny hs-mut">No materials added.</p>
      ) : (
        <ul className="hs-mat-on">
          {chosen.map((material) => (
            <li key={keyOf(material)}>
              <span>
                {material.name}
                {material.unitCostPence !== undefined && (
                  <small className="hs-tiny hs-mut">
                    {' '}
                    · {formatPence(material.unitCostPence)} each ·{' '}
                    {formatPence(material.unitCostPence * material.quantity)}
                  </small>
                )}
              </span>
              <span className="hs-qty">
                <Button
                  type="button"
                  variant="ghost"
                  block={false}
                  disabled={material.quantity <= 1}
                  onClick={() => setQuantity(keyOf(material), material.quantity - 1)}
                >
                  <span aria-hidden="true">−</span>
                  <span className="hs-sr">Fewer {material.name}</span>
                </Button>
                <span className="hs-qty-n">{material.quantity}</span>
                <Button
                  type="button"
                  variant="ghost"
                  block={false}
                  disabled={material.quantity >= MATERIAL_MAX}
                  onClick={() => setQuantity(keyOf(material), material.quantity + 1)}
                >
                  <span aria-hidden="true">+</span>
                  <span className="hs-sr">More {material.name}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  block={false}
                  onClick={() => onChange(chosen.filter((item) => keyOf(item) !== keyOf(material)))}
                >
                  <span aria-hidden="true">Remove</span>
                  <span className="hs-sr">Remove {material.name}</span>
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <label className="hs-stack">
        Add a material
        <input
          type="search"
          value={words}
          onChange={(event) => setWords(event.target.value)}
          className="hs-field"
          placeholder="Search for a material"
        />
      </label>
      {searching && search.isError && <p role="alert">The price list could not be searched. Try again.</p>}
      {searching && search.isSuccess && results.length === 0 && <p>Nothing on the list matches.</p>}
      {searching && results.length > 0 && (
        <ul className="hs-mat-add">
          {results.map((item) => (
            <li key={item.ref}>
              <span>
                {item.name}
                <small className="hs-tiny hs-mut"> · {formatPence(item.unitCostPence)} each</small>
              </span>
              <Button
                type="button"
                variant="line"
                size="sm"
                block={false}
                onClick={() => {
                  onChange([
                    ...chosen,
                    {
                      skuCode: item.ref.replace(/^sku:/, ''),
                      name: item.name,
                      unitCostPence: item.unitCostPence,
                      quantity: 1,
                    },
                  ]);
                  setWords('');
                }}
              >
                <span aria-hidden="true">Add</span>
                <span className="hs-sr">Add {item.name}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

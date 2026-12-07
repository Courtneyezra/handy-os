/** A home's file as it is read, not edited: where things are, what is in the home, with photos. */
import { HOME_PLACE_WORDS, itemWords, type HomeFileView } from '@handy-os/contracts';

/** True when there is nothing in the file to read. `access` counts only where `withAccess` is set. */
export const homeFileEmpty = (file: HomeFileView, withAccess: boolean) =>
  !file.places.length &&
  !file.inventory.length &&
  !(withAccess && (file.access.getting_in || file.access.parking));

export function HomeFileRead({ file, withAccess }: { file: HomeFileView; withAccess: boolean }) {
  return (
    <div className="hs-stack" aria-label="Home file">
      {withAccess && (file.access.getting_in || file.access.parking) && (
        <ul>
          {file.access.getting_in && <li>Getting in: {file.access.getting_in}</li>}
          {file.access.parking && <li>Parking: {file.access.parking}</li>}
        </ul>
      )}
      {file.places.length > 0 && (
        <>
          <p>
            <b>Where things are</b>
          </p>
          <ul>
            {file.places.map((place) => (
              <li key={place.kind}>
                {HOME_PLACE_WORDS[place.kind]}: {place.where}
                {place.note ? ` (${place.note})` : ''}
              </li>
            ))}
          </ul>
        </>
      )}
      {file.inventory.length > 0 && (
        <>
          <p>
            <b>In the home</b>
          </p>
          <ul>
            {file.inventory.map((each) => (
              <li key={each.itemId}>
                {each.photoUrl && (
                  <img src={each.photoUrl} alt={`Photo of ${each.item}`} width={48} height={48} />
                )}{' '}
                {itemWords(each)}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

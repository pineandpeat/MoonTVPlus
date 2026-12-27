import Image from 'next/image';

import { useSite } from './SiteProvider';

export function SiteBrand() {
  const { siteName } = useSite();
  return (
    <span className='inline-flex items-center gap-2 font-bold tracking-tight text-sky-900 dark:text-sky-100'>
      <Image
        src='/icons/icon-180x180.png'
        alt=''
        width={32}
        height={32}
        unoptimized
        className='rounded-lg'
      />
      {siteName}
    </span>
  );
}

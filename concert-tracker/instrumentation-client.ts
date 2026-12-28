/** Next.js runs this in the browser before the app, and calls the function when somebody goes to another page. */
import { pageChange } from '@/lib/pageChange';

export const onRouterTransitionStart = (url: string) => pageChange.start(url);

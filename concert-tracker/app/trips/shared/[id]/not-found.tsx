import Link from 'next/link';

export default function NoTrip() {
  return (
    <div className="min-h-page bg-gray-50 py-6 dark:bg-gray-900 sm:py-8">
      <div className="page-column">
        <h1 className="text-4xl font-bold">No such trip</h1>
        <p className="mt-4">No friend shows you a trip here. It may be over, or they don’t show it any more.</p>
        <p className="mt-4"><Link href="/trips" className="text-blue-700 underline underline-offset-2 dark:text-blue-400">Trips</Link></p>
      </div>
    </div>
  );
}

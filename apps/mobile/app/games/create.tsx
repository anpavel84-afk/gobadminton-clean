import { useLocalSearchParams } from 'expo-router';
import { CreateGame } from '../../src/components/create-game.tsx';
export default function CreateGameRoute() {
  const { inviteContinuation } = useLocalSearchParams<{ inviteContinuation?: string | string[] }>();
  return <CreateGame continuationToken={typeof inviteContinuation === 'string' ? inviteContinuation : undefined} />;
}

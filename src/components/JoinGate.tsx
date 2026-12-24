import { useState, useEffect } from "react";
import { useMutation } from "../lib/convex";
import { getErrorMessage } from "../lib/errorReporting";
import { api } from "../../convex/_generated/api";
import { Id, Doc } from "../../convex/_generated/dataModel";
import { getLastUsedName, setLastUsedName } from "../lib/userPreferences";
import { storeParticipant } from "../lib/sessionStorage";
import { addBillToHistory } from "../lib/billHistory";
import { useSpotPicker } from "../lib/useSpotPicker";
import SpotPicker from "./SpotPicker";

interface JoinGateProps {
  session: { _id: Id<"sessions">; code: string; hostName: string };
  participants: Doc<"participants">[] | undefined;
  onJoined: (participantId: Id<"participants">) => void;
}

export default function JoinGate({
  session,
  participants,
  onJoined,
}: JoinGateProps) {
  const [name, setName] = useState("");
  const [isJoining, setIsJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const joinSession = useMutation(api.participants.join);
  const spotPicker = useSpotPicker({ participants, name, setName });

  // Pre-fill name from localStorage on mount
  useEffect(() => {
    const savedName = getLastUsedName();
    if (savedName) {
      setName(savedName);
    }
  }, []);

  async function handleJoin() {
    if (!name.trim() || isJoining) return;

    setIsJoining(true);
    setError(null);

    try {
      const participantId = await joinSession({
        sessionId: session._id,
        name: name.trim(),
        placeholderId: spotPicker.placeholderId,
      });

      // Store participant ID for session restoration on future visits
      storeParticipant(session.code, participantId);

      // Save name for future pre-fill
      setLastUsedName(name.trim());

      // Add to bill history for quick access
      addBillToHistory({
        code: session.code,
        participantName: name.trim(),
        participantId,
      });

      // Notify parent to show bill content
      onJoined(participantId);
    } catch (err) {
      // Unexpected failures were already reported by the useMutation wrapper
      setError(getErrorMessage(err, "Failed to join bill"));
      spotPicker.handleJoinError(err);
      setIsJoining(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter" && name.trim() && !isJoining) {
      handleJoin();
    }
  }

  return (
    <div className="max-w-md mx-auto">
      {/* Session Code Header */}
      <div className="p-4 bg-blue-50 dark:bg-blue-950 border-b border-blue-100 dark:border-blue-900 text-center">
        <span className="text-2xl font-mono font-bold tracking-widest text-blue-600 dark:text-blue-400">
          {session.code}
        </span>
        <p className="text-sm text-gray-600 dark:text-gray-300 mt-1">
          Hosted by {session.hostName}
        </p>
      </div>

      {/* Join Form */}
      <div className="p-6 space-y-6">
        <div className="text-center">
          <h1 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-2">
            Join this bill
          </h1>
          <p className="text-gray-600 dark:text-gray-300">
            Enter your name to see items and claim your share.
          </p>
        </div>

        <div className="space-y-4">
          {/* People the host added who haven't joined yet */}
          <SpotPicker picker={spotPicker} name={name} />

          {/* Name input */}
          <div className="space-y-2">
            <label
              htmlFor="join-name"
              className="block text-sm font-medium text-gray-700 dark:text-gray-200"
            >
              Your name
            </label>
            <input
              id="join-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Enter your name"
              autoComplete="name"
              autoCapitalize="words"
              autoFocus
              className="w-full px-4 py-3 text-lg border border-gray-300 dark:border-gray-500 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>

          {/* Error display */}
          {error && (
            <div className="p-3 bg-red-50 dark:bg-red-950 border border-red-200 dark:border-red-800 rounded-lg">
              <p className="text-red-600 dark:text-red-400 text-sm">{error}</p>
            </div>
          )}

          {/* Join button */}
          <button
            onClick={handleJoin}
            disabled={!name.trim() || isJoining}
            className="w-full py-4 text-lg font-semibold text-white bg-blue-500 dark:bg-blue-600 rounded-lg hover:bg-blue-600 dark:hover:bg-blue-700 active:bg-blue-700 dark:active:bg-blue-800 transition-colors disabled:bg-gray-300 dark:disabled:bg-gray-700 dark:disabled:text-gray-400 disabled:cursor-not-allowed"
          >
            {isJoining ? "Joining..." : "Join Bill"}
          </button>
        </div>
      </div>
    </div>
  );
}

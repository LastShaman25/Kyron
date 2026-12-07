"use client";

import { useEffect, useRef, useState } from "react";

import { generateCourseSetup } from "@/features/drafts/workspaces/api";
import type { DraftWorkspace, GenerateCourseSetupRequest } from "@/types/api";

export type CourseSetupGeneratorState = {
  errorMessage: string | null;
  phase: "idle" | "generating" | "generated" | "error";
  // When the running generation began (ms), for its clock; null otherwise.
  startedAt: number | null;
};

const IDLE: CourseSetupGeneratorState = {
  errorMessage: null,
  phase: "idle",
  startedAt: null,
};

export function useCourseSetupGenerator() {
  const controllerRef = useRef<AbortController | null>(null);
  const [state, setState] = useState<CourseSetupGeneratorState>(IDLE);

  async function generate(
    input: GenerateCourseSetupRequest,
  ): Promise<DraftWorkspace | null> {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ errorMessage: null, phase: "generating", startedAt: Date.now() });

    try {
      const setup = await generateCourseSetup(input, controller.signal);

      if (!controller.signal.aborted) {
        setState({ errorMessage: null, phase: "generated", startedAt: null });
        return setup;
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setState({
          errorMessage:
            error instanceof Error
              ? error.message
              : "The course setup could not be generated.",
          phase: "error",
          startedAt: null,
        });
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;

        // Aborted without a newer generation taking over: nothing is running.
        if (controller.signal.aborted) {
          setState(IDLE);
        }
      }
    }

    return null;
  }

  function reset() {
    setState(IDLE);
  }

  useEffect(
    () => () => {
      controllerRef.current?.abort();
    },
    [],
  );

  return { generate, reset, state };
}

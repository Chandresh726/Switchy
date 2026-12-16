#include <windows.h>
#include <stdio.h>

int main(void) {
    REASON_CONTEXT reason = {0};
    reason.Version = POWER_REQUEST_CONTEXT_VERSION;
    reason.Flags = POWER_REQUEST_CONTEXT_SIMPLE_STRING;
    reason.Reason.SimpleReasonString = L"Switchy is scraping or matching jobs";

    HANDLE request = PowerCreateRequest(&reason);
    if (request == INVALID_HANDLE_VALUE) {
        fprintf(stderr, "PowerCreateRequest failed: %lu\n", GetLastError());
        return 1;
    }
    if (!PowerSetRequest(request, PowerRequestSystemRequired)) {
        fprintf(stderr, "PowerSetRequest failed: %lu\n", GetLastError());
        CloseHandle(request);
        return 1;
    }

    puts("ready");
    fflush(stdout);
    // The parent owns the write end, so even an unexpected exit closes it.
    while (getchar() != EOF) {}
    PowerClearRequest(request, PowerRequestSystemRequired);
    CloseHandle(request);
    return 0;
}

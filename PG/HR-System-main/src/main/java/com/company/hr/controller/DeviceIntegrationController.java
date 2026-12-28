package com.company.hr.controller;

import com.company.hr.dto.Dtos.DevicePunchBatchRequest;
import com.company.hr.dto.Dtos.DevicePunchBatchResponse;
import com.company.hr.service.DeviceSyncService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.*;

/** Server-to-server endpoint for the fingerprint sync script. Protected by the X-API-Key header, not by JWT. */
@RestController
@RequestMapping("/api/integrations/device")
@RequiredArgsConstructor
public class DeviceIntegrationController {

    private final DeviceSyncService deviceSyncService;

    @PostMapping("/punches")
    public DevicePunchBatchResponse punches(
            @RequestHeader(value = "X-API-Key", required = false) String apiKey,
            @Valid @RequestBody DevicePunchBatchRequest req) {
        deviceSyncService.verifyKey(apiKey);
        return deviceSyncService.recordBatch(req.entries());
    }
}

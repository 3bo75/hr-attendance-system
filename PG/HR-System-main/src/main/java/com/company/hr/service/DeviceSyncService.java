package com.company.hr.service;

import com.company.hr.dto.Dtos.DevicePunchBatchResponse;
import com.company.hr.dto.Dtos.DevicePunchEntry;
import com.company.hr.enums.AttendanceType;
import com.company.hr.enums.PunchSource;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

/**
 * Receives punches that the sync script pulled from the fingerprint device and stores them through the same
 * business rules as every other punch (duplicates ignored, lateness and automatic deduction on first check-in).
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DeviceSyncService {

    private final AttendanceService attendanceService;
    private final SystemSettingService settingService;

    @Value("${app.integrations.device-api-key:}")
    private String apiKey;

    /** If no key is configured, every call is rejected (the endpoint is never open by accident). */
    public void verifyKey(String provided) {
        if (apiKey == null || apiKey.isBlank()) {
            log.warn("Device sync rejected: DEVICE_API_KEY is not configured on the server");
            throw new AccessDeniedException("Invalid or missing API key");
        }
        if (provided == null || !MessageDigest.isEqual(apiKey.getBytes(StandardCharsets.UTF_8),
                provided.getBytes(StandardCharsets.UTF_8))) {
            log.warn("Device sync rejected: X-API-Key header {}", provided == null ? "is missing" : "does not match");
            throw new AccessDeniedException("Invalid or missing API key");
        }
    }

    /**
     * Punches are processed oldest first: "first check-in of the day" (and so the late deduction) is decided by
     * what is already stored, so an out-of-order batch would otherwise flag several check-ins of one day as late.
     * Each punch is saved in its own transaction, so one bad row never rolls back the others.
     */
    public DevicePunchBatchResponse recordBatch(List<DevicePunchEntry> entries) {
        Set<Integer> checkInCodes = settingService.getCheckInCodes();
        List<DevicePunchEntry> ordered = entries.stream()
                .sorted(Comparator.comparing(DevicePunchEntry::timestamp)).toList();

        int recorded = 0, duplicates = 0, rejected = 0;
        Set<String> unknown = new TreeSet<>();

        for (DevicePunchEntry e : ordered) {
            String machineId = e.machineId().trim();
            int code = e.punchCode() != null ? e.punchCode() : 0;
            AttendanceType type = checkInCodes.contains(code) ? AttendanceType.CHECK_IN : AttendanceType.CHECK_OUT;
            try {
                switch (attendanceService.recordPunch(machineId, e.timestamp(), type, PunchSource.DEVICE)) {
                    case RECORDED -> recorded++;
                    case DUPLICATE -> duplicates++;
                    case UNKNOWN_USER, INACTIVE_USER -> {
                        rejected++;
                        unknown.add(machineId);
                    }
                }
            } catch (DataIntegrityViolationException ex) {
                duplicates++;
            }
        }
        log.info("Device sync: recorded={}, duplicates={}, rejected={}", recorded, duplicates, rejected);
        return new DevicePunchBatchResponse(recorded, duplicates, rejected, List.copyOf(unknown));
    }
}

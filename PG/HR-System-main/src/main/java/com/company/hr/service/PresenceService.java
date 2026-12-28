package com.company.hr.service;

import com.company.hr.dto.Dtos.PresenceBatchResponse;
import com.company.hr.dto.Dtos.PresenceOverviewResponse;
import com.company.hr.dto.Dtos.PresenceEntry;
import com.company.hr.dto.Dtos.PresenceResponse;
import com.company.hr.entity.Attendance;
import com.company.hr.entity.User;
import com.company.hr.entity.WifiPresence;
import com.company.hr.enums.AttendanceType;
import com.company.hr.exception.ResourceNotFoundException;
import com.company.hr.repository.AttendanceRepository;
import com.company.hr.repository.UserRepository;
import com.company.hr.repository.WifiPresenceRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
public class PresenceService {

    private final WifiPresenceRepository repository;
    private final UserRepository userRepository;
    private final AttendanceRepository attendanceRepository;

    /**
     * Merges Wi-Fi sightings into one row per employee per day (earliest first-seen, latest last-seen),
     * so the same data can be sent more than once and in any order.
     * Devices that don't belong to an active employee (visitors, unknown IDs) are counted and skipped.
     */
    @Transactional
    public PresenceBatchResponse recordBatch(List<PresenceEntry> entries) {
        int updated = 0;
        int unknown = 0;
        for (PresenceEntry e : entries) {
            User user = userRepository.findByMachineId(e.machineId().trim()).orElse(null);
            if (user == null || !Boolean.TRUE.equals(user.getIsActive())) {
                unknown++;
                continue;
            }
            LocalDateTime first = e.firstSeenAt();
            LocalDateTime last = (e.lastSeenAt() != null && !e.lastSeenAt().isBefore(first)) ? e.lastSeenAt() : first;
            merge(user, first, last);
            updated++;
        }
        return new PresenceBatchResponse(updated, unknown);
    }

    @Transactional(readOnly = true)
    public List<PresenceResponse> find(Long userId, LocalDate from, LocalDate to) {
        if (!userRepository.existsById(userId)) {
            throw new ResourceNotFoundException("User not found: " + userId);
        }
        return repository.findByUserIdAndPresenceDateBetweenOrderByPresenceDateAsc(userId, from, to)
                .stream().map(PresenceResponse::from).toList();
    }

    /**
     * HR view for one day: every active employee that has a Machine ID, with the Wi-Fi first/last seen and the
     * first check-in. An employee who was on the Wi-Fi but never punched shows firstSeenAt without firstCheckIn.
     */
    @Transactional(readOnly = true)
    public List<PresenceOverviewResponse> overview(LocalDate date) {
        Map<Long, WifiPresence> presenceByUser = repository.findByPresenceDate(date).stream()
                .collect(Collectors.toMap(p -> p.getUser().getId(), p -> p, (a, b) -> a));
        Map<Long, LocalDateTime> firstCheckIn = new HashMap<>();
        for (Attendance a : attendanceRepository.findAllWithUserBetween(date.atStartOfDay(), date.atTime(LocalTime.MAX))) {
            if (a.getType() == AttendanceType.CHECK_IN) {
                firstCheckIn.merge(a.getUser().getId(), a.getTimestamp(), (x, y) -> x.isBefore(y) ? x : y);
            }
        }
        return userRepository.findAll().stream()
                .filter(u -> Boolean.TRUE.equals(u.getIsActive()) && u.getMachineId() != null && !u.getMachineId().isBlank())
                .sorted(Comparator.comparing(User::getFullName, String.CASE_INSENSITIVE_ORDER))
                .map(u -> {
                    WifiPresence p = presenceByUser.get(u.getId());
                    return new PresenceOverviewResponse(u.getId(), u.getFullName(), u.getMachineId(), date,
                            p != null ? p.getFirstSeenAt() : null, p != null ? p.getLastSeenAt() : null,
                            firstCheckIn.get(u.getId()));
                })
                .toList();
    }

    private void merge(User user, LocalDateTime first, LocalDateTime last) {
        LocalDate date = first.toLocalDate();
        WifiPresence presence = repository.findByUserIdAndPresenceDate(user.getId(), date).orElse(null);
        if (presence == null) {
            repository.save(WifiPresence.builder()
                    .user(user).presenceDate(date).firstSeenAt(first).lastSeenAt(last).build());
            return;
        }
        if (first.isBefore(presence.getFirstSeenAt())) presence.setFirstSeenAt(first);
        if (last.isAfter(presence.getLastSeenAt())) presence.setLastSeenAt(last);
    }
}
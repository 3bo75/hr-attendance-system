import React, { useState, useEffect } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faUsers,
  faCalendarCheck,
  faSuitcaseRolling,
  faMoneyCheckDollar,
  faChartLine,
  faBell,
  faSearch,
  faBuilding,
  faRightFromBracket,
  faPlus,
  faEdit,
  faCheck,
  faTimes,
  faSpinner,
  faClock,
  faKey,
  faXmark,
  faQrcode,
  faFingerprint,
  faWifi,
  faBars,
  // start dark
  faSun,
  faMoon,
  // end dark
} from "@fortawesome/free-solid-svg-icons";
import { useNavigate } from "react-router-dom";
import axios from "axios";
// start dark
import { useTheme } from "../../useTheme";
// end dark

import { API_BASE_URL } from "../../config/api";

const api = axios.create({
  baseURL: API_BASE_URL,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem("token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

const HRDashboard = () => {
  const navigate = useNavigate();
  // start dark
  const { theme, toggleTheme } = useTheme();
  // end dark
  const storedUser = JSON.parse(localStorage.getItem("user") || "{}");

  const [activeTab, setActiveTab] = useState("dashboard");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [globalError, setGlobalError] = useState("");
  const [globalSuccess, setGlobalSuccess] = useState("");

  const [employees, setEmployees] = useState([]);
  const [leaves, setLeaves] = useState([]);
  const [permissions, setPermissions] = useState([]);
  const [loading, setLoading] = useState(false);

  const [selectedEmpForAtt, setSelectedEmpForAtt] = useState("");
  const [dailyAttendance, setDailyAttendance] = useState([]);
  const [rawAttendance, setRawAttendance] = useState([]);
  const [presenceRows, setPresenceRows] = useState([]);
  const [presenceDate, setPresenceDate] = useState(() =>
    new Date().toLocaleDateString("en-CA"),
  );
  const [presenceClock, setPresenceClock] = useState({
    now: 0,
    isToday: false,
  });
  const [attFrom, setAttFrom] = useState(
    () => `${new Date().toISOString().slice(0, 8)}01`,
  );
  const [attTo, setAttTo] = useState(
    () => new Date().toISOString().split("T")[0],
  );

  const [showUserModal, setShowUserModal] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [userForm, setUserForm] = useState({
    fullName: "",
    email: "",
    password: "",
    baseSalary: "",
    monthlyLeaveDays: 2,
    workDaysPerWeek: 5,
    role: "EMPLOYEE",
    jobTitle: "",
    machineId: "",
    isActive: true,
  });

  const [hrNotes, setHrNotes] = useState({});
  const [payrollUser, setPayrollUser] = useState("");
  const [payrollMonth, setPayrollMonth] = useState(() =>
    new Date().toISOString().slice(0, 7),
  );
  const [salaryData, setSalaryData] = useState(null);

  const showAlert = (message, isError = false) => {
    if (isError) {
      setGlobalError(message);
      setGlobalSuccess("");
    } else {
      setGlobalSuccess(message);
      setGlobalError("");
    }
    setTimeout(() => {
      setGlobalError("");
      setGlobalSuccess("");
    }, 4000);
  };

  const fetchAllData = async () => {
    setLoading(true);
    try {
      const [empRes, leavesRes, permsRes] = await Promise.all([
        api.get("/api/users"),
        api.get("/api/leaves"),
        api.get("/api/permissions"),
      ]);
      setEmployees(empRes.data || []);
      setLeaves(leavesRes.data || []);
      setPermissions(permsRes.data || []);
      if (empRes.data?.length > 0) {
        setSelectedEmpForAtt(empRes.data[0].id);
        setPayrollUser(empRes.data[0].id);
      }
    } catch (error) {
      if (error.response?.status === 401 || error.response?.status === 403) {
        localStorage.removeItem("token");
        localStorage.removeItem("user");
        navigate("/");
      } else {
        showAlert(
          error.response?.data?.message || "Failed to fetch HR data",
          true,
        );
      }
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token || storedUser?.role?.toUpperCase() !== "HR") {
      navigate("/");
      return;
    }
    fetchAllData();
  }, []);

  const fetchEmployeeAttendance = async (userId, from, to) => {
    if (!userId) return;
    try {
      const [dailyRes, rawRes] = await Promise.all([
        api.get(`/api/attendance/user/${userId}/daily`, {
          params: { from, to },
        }),
        api.get(`/api/attendance/user/${userId}`, { params: { from, to } }),
      ]);
      setDailyAttendance(dailyRes.data || []);
      setRawAttendance(rawRes.data || []);
    } catch (err) {
      showAlert("Failed to fetch employee attendance logs", true);
    }
  };

  useEffect(() => {
    if (selectedEmpForAtt) {
      fetchEmployeeAttendance(selectedEmpForAtt, attFrom, attTo);
    }
  }, [selectedEmpForAtt, attFrom, attTo]);

  const PRESENCE_ONLINE_MINUTES = 3;
  const fetchPresence = async (date, silent = false) => {
    try {
      const res = await api.get("/api/attendance/presence", {
        params: { date },
      });
      setPresenceRows(res.data || []);
      setPresenceClock({
        now: Date.now(),
        isToday: date === new Date().toLocaleDateString("en-CA"),
      });
    } catch (err) {
      if (!silent) showAlert("Failed to fetch Wi-Fi presence", true);
    }
  };

  useEffect(() => {
    if (activeTab !== "presence") return undefined;
    fetchPresence(presenceDate);
    const timer = setInterval(() => fetchPresence(presenceDate, true), 30000);
    return () => clearInterval(timer);
  }, [activeTab, presenceDate]);

  const handleSaveUser = async (e) => {
    e.preventDefault();
    try {
      if (editingUser) {
        const updatePayload = {
          fullName: userForm.fullName,
          jobTitle: userForm.jobTitle,
          baseSalary: Number(userForm.baseSalary),
          monthlyLeaveDays: Number(userForm.monthlyLeaveDays),
          workDaysPerWeek: Number(userForm.workDaysPerWeek),
          machineId: userForm.machineId,
          role: userForm.role,
          isActive: Boolean(userForm.isActive),
        };
        if (userForm.password && userForm.password.trim()) {
          updatePayload.password = userForm.password;
        }
        await api.put(`/api/users/${editingUser.id}`, updatePayload);
        showAlert("Employee updated successfully");
      } else {
        await api.post("/api/users", {
          fullName: userForm.fullName,
          email: userForm.email.trim().toLowerCase(),
          password: userForm.password,
          baseSalary: Number(userForm.baseSalary),
          monthlyLeaveDays: Number(userForm.monthlyLeaveDays),
          workDaysPerWeek: Number(userForm.workDaysPerWeek),
          role: userForm.role,
          jobTitle: userForm.jobTitle || null,
          machineId: userForm.machineId || null,
        });
        showAlert("Employee added successfully");
      }
      setShowUserModal(false);
      fetchAllData();
    } catch (err) {
      showAlert(err.response?.data?.message || "Failed to save employee", true);
    }
  };

  const handleLeaveDecision = async (id, status) => {
    try {
      await api.patch(`/api/leaves/${id}/decision`, {
        status,
        hrNotes: hrNotes[id] || "",
      });
      showAlert(`Leave request ${status.toLowerCase()} successfully`);
      const res = await api.get("/api/leaves");
      setLeaves(res.data || []);
    } catch (err) {
      showAlert("Failed to process leave decision", true);
    }
  };

  const handlePermissionDecision = async (id, status) => {
    try {
      await api.patch(`/api/permissions/${id}/decision`, {
        status,
        hrNotes: hrNotes[id] || "",
      });
      showAlert(`Permission request ${status.toLowerCase()} successfully`);
      const res = await api.get("/api/permissions");
      setPermissions(res.data || []);
    } catch (err) {
      showAlert("Failed to process permission decision", true);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    navigate("/");
  };

  const handleSelectTab = (tab) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  const renderAttendanceMethod = (dateStr, firstCheckIn) => {
    if (!firstCheckIn) {
      // start dark
      return <span className="text-gray-400 dark:text-gray-600 text-xs">-</span>;
      // end dark
    }
    const dayLogs = rawAttendance.filter(
      (log) => log.timestamp && log.timestamp.startsWith(dateStr),
    );
    if (dayLogs.length === 0) {
      // start dark
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
          <FontAwesomeIcon icon={faFingerprint} /> Fingerprint
        </span>
      );
      // end dark
    }
    const sources = [
      ...new Set(dayLogs.map((log) => (log.source || "").toUpperCase())),
    ];
    const hasQr = sources.includes("QR");
    const hasDevice = sources.some((s) => s !== "QR");

    if (hasQr && hasDevice) {
      // start dark
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-purple-500/10 text-purple-700 dark:text-purple-300 border border-purple-500/20">
          <FontAwesomeIcon icon={faQrcode} /> QR & Fingerprint
        </span>
      );
      // end dark
    }
    if (hasQr) {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-[#4E82F7]/15 text-[#4E82F7] border border-[#4E82F7]/30">
          <FontAwesomeIcon icon={faQrcode} /> QR Code
        </span>
      );
    }
    // start dark
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
        <FontAwesomeIcon icon={faFingerprint} /> Fingerprint
      </span>
    );
    // end dark
  };

  const filteredEmployees = employees.filter(
    (emp) =>
      emp.fullName?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      emp.email?.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  return (
    // start dark
    <div className="flex h-screen w-full bg-[#F8FAFC] dark:bg-[#070B14] font-sans text-slate-900 dark:text-white overflow-hidden transition-colors">
    {/* end dark */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 bg-black/60 z-30 lg:hidden"
        />
      )}

      {/* start dark */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-white dark:bg-[#0E1526] border-r border-gray-200 dark:border-gray-800 flex flex-col justify-between transform transition-transform duration-200 ease-in-out lg:static lg:translate-x-0 shrink-0 ${
          mobileMenuOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div>
          <div className="h-20 flex items-center justify-between px-6 lg:px-8 border-b border-gray-200 dark:border-gray-800">
            <div className="flex items-center">
              <div className="flex h-8 w-8 items-center justify-center rounded bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20 mr-3">
                <FontAwesomeIcon icon={faBuilding} className="text-sm" />
              </div>
              <span className="text-lg font-bold tracking-wide text-slate-900 dark:text-gray-100">
                HR<span className="text-[#4E82F7] font-light">System</span>
              </span>
            </div>
            <button
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden text-gray-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white p-1"
            >
              <FontAwesomeIcon icon={faXmark} />
            </button>
          </div>
      {/* end dark */}

          <nav className="p-4 space-y-2 mt-4">
            {/* start dark */}
            <button
              onClick={() => handleSelectTab("dashboard")}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${
                activeTab === "dashboard"
                  ? "bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20"
                  : "text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800/50"
              }`}
            >
              <FontAwesomeIcon icon={faChartLine} />
              <span className="text-sm font-medium">Dashboard</span>
            </button>

            <button
              onClick={() => handleSelectTab("employees")}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${
                activeTab === "employees"
                  ? "bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20"
                  : "text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800/50"
              }`}
            >
              <FontAwesomeIcon icon={faUsers} />
              <span className="text-sm font-medium">Employees</span>
            </button>

            <button
              onClick={() => handleSelectTab("attendance")}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${
                activeTab === "attendance"
                  ? "bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20"
                  : "text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800/50"
              }`}
            >
              <FontAwesomeIcon icon={faCalendarCheck} />
              <span className="text-sm font-medium">Attendance</span>
            </button>

            <button
              onClick={() => handleSelectTab("presence")}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${
                activeTab === "presence"
                  ? "bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20"
                  : "text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800/50"
              }`}
            >
              <FontAwesomeIcon icon={faWifi} />
              <span className="text-sm font-medium">Wi-Fi Presence</span>
            </button>

            <button
              onClick={() => handleSelectTab("leaves")}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${
                activeTab === "leaves"
                  ? "bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20"
                  : "text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800/50"
              }`}
            >
              <FontAwesomeIcon icon={faSuitcaseRolling} />
              <span className="text-sm font-medium">Leave Requests</span>
            </button>

            <button
              onClick={() => handleSelectTab("permissions")}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${
                activeTab === "permissions"
                  ? "bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20"
                  : "text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800/50"
              }`}
            >
              <FontAwesomeIcon icon={faClock} />
              <span className="text-sm font-medium">Permissions</span>
            </button>

            <button
              onClick={() => handleSelectTab("payroll")}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${
                activeTab === "payroll"
                  ? "bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20"
                  : "text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800/50"
              }`}
            >
              <FontAwesomeIcon icon={faMoneyCheckDollar} />
              <span className="text-sm font-medium">Payroll</span>
            </button>
            {/* end dark */}
          </nav>
        </div>

        {/* start dark */}
        <div className="p-4 border-t border-gray-200 dark:border-gray-800">
          <button
            onClick={handleLogout}
            className="flex w-full items-center gap-3 px-4 py-3 text-red-600 dark:text-red-400 hover:text-red-500 dark:hover:text-red-300 hover:bg-red-500/10 dark:hover:bg-red-400/10 rounded-lg transition-all"
          >
            <FontAwesomeIcon icon={faRightFromBracket} />
            <span className="text-sm font-medium">Logout</span>
          </button>
        </div>
        {/* end dark */}
      </aside>

      <main className="flex-1 min-w-0 flex flex-col h-full relative overflow-y-auto overflow-x-hidden">
        <div className="hidden lg:block absolute top-[-10%] right-[-5%] w-160 h-160 rounded-full bg-[#4E82F7] opacity-[0.02] blur-[100px] pointer-events-none"></div>

        {/* start dark */}
        <header className="h-20 flex items-center justify-between gap-3 px-4 sm:px-6 lg:px-10 border-b border-gray-200 dark:border-gray-800 bg-white/85 dark:bg-[#070B14]/80 backdrop-blur-md sticky top-0 z-10 shrink-0">
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg bg-gray-100 dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 text-gray-700 dark:text-gray-300 hover:text-slate-900 dark:hover:text-white shrink-0"
              aria-label="Open menu"
            >
              <FontAwesomeIcon icon={faBars} />
            </button>

            {activeTab === "employees" && (
              <div className="flex items-center w-full max-w-96 relative group">
                <FontAwesomeIcon
                  icon={faSearch}
                  className="absolute left-4 text-gray-400 dark:text-gray-500 group-focus-within:text-[#4E82F7] transition-colors"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search employees by name or email..."
                  className="w-full bg-gray-100 dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-full py-2.5 pl-11 pr-4 text-sm text-slate-900 dark:text-white outline-none focus:border-[#4E82F7] transition-all placeholder:text-gray-400 dark:placeholder:text-gray-600"
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-3 sm:gap-5 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-200 dark:border-gray-800 bg-gray-100 dark:bg-[#0E1526] text-gray-700 dark:text-gray-300 hover:border-[#4E82F7] hover:text-[#4E82F7] transition-all"
              aria-label="Toggle theme"
            >
              <FontAwesomeIcon icon={theme === "dark" ? faSun : faMoon} />
            </button>

            <button className="relative text-gray-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white transition-colors">
              <FontAwesomeIcon icon={faBell} className="text-lg" />
              {(leaves.some((l) => l.status === "PENDING") ||
                permissions.some((p) => p.status === "PENDING")) && (
                <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-red-500"></span>
              )}
            </button>
            <div className="flex items-center gap-3 pl-3 sm:pl-6 border-l border-gray-200 dark:border-gray-800">
              <div className="text-right hidden sm:block">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {storedUser.fullName || "Admin User"}
                </p>
                <p className="text-xs text-[#4E82F7]">
                  {storedUser.role || "HR Manager"}
                </p>
              </div>
              <div className="h-10 w-10 rounded-full bg-gray-200 dark:bg-gray-700 flex items-center justify-center border-2 border-gray-300 dark:border-gray-600 overflow-hidden shrink-0">
                <img
                  src={`https://ui-avatars.com/api/?name=${encodeURIComponent(storedUser.fullName || "Admin")}&background=4E82F7&color=fff`}
                  alt="Admin"
                />
              </div>
            </div>
          </div>
        </header>
        {/* end dark */}

        <div className="p-4 sm:p-6 lg:p-10 z-10 w-full max-w-full">
          {/* start dark */}
          {globalError && (
            <div className="mb-6 p-4 rounded-lg bg-red-500/10 dark:bg-red-900/25 border border-red-500/30 dark:border-red-500/40 text-red-700 dark:text-red-400 text-sm">
              {globalError}
            </div>
          )}
          {globalSuccess && (
            <div className="mb-6 p-4 rounded-lg bg-emerald-500/10 dark:bg-green-900/25 border border-emerald-500/30 dark:border-green-500/40 text-emerald-700 dark:text-green-400 text-sm">
              {globalSuccess}
            </div>
          )}

          {loading ? (
            <div className="p-20 text-center text-gray-500 dark:text-gray-400">
          {/* end dark */}
              <FontAwesomeIcon
                icon={faSpinner}
                spin
                className="text-3xl text-[#4E82F7] mb-3"
              />
              <p>Loading system data...</p>
            </div>
          ) : (
            <>
              {activeTab === "dashboard" && (
                <div>
                  {/* start dark */}
                  <div className="mb-8">
                    <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white mb-2">
                      Dashboard Overview
                    </h1>
                    <p className="text-gray-600 dark:text-gray-400 text-sm">
                      Welcome back. Here is the organization's workforce status
                      today.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-10">
                    <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-6 relative overflow-hidden">
                      <div className="flex justify-between items-start mb-4">
                        <div>
                          <p className="text-gray-500 dark:text-gray-400 text-sm font-medium mb-1">
                            Total Employees
                          </p>
                          <h3 className="text-3xl font-bold text-slate-900 dark:text-white">
                            {employees.length}
                          </h3>
                        </div>
                        <div className="h-10 w-10 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                          <FontAwesomeIcon icon={faUsers} />
                        </div>
                      </div>
                      <p className="text-xs text-emerald-600 dark:text-green-400">Active Directory</p>
                      <div className="absolute -bottom-4 -right-4 h-20 w-20 rounded-full bg-blue-500 opacity-5 blur-2xl"></div>
                    </div>

                    <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-6 relative overflow-hidden">
                      <div className="flex justify-between items-start mb-4">
                        <div>
                          <p className="text-gray-500 dark:text-gray-400 text-sm font-medium mb-1">
                            Pending Leaves
                          </p>
                          <h3 className="text-3xl font-bold text-slate-900 dark:text-white">
                            {
                              leaves.filter((l) => l.status === "PENDING")
                                .length
                            }
                          </h3>
                        </div>
                        <div className="h-10 w-10 rounded-lg bg-orange-500/10 text-orange-600 dark:text-orange-400 flex items-center justify-center">
                          <FontAwesomeIcon icon={faSuitcaseRolling} />
                        </div>
                      </div>
                      <p className="text-xs text-gray-500">Requires review</p>
                      <div className="absolute -bottom-4 -right-4 h-20 w-20 rounded-full bg-orange-500 opacity-5 blur-2xl"></div>
                    </div>

                    <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-6 relative overflow-hidden">
                      <div className="flex justify-between items-start mb-4">
                        <div>
                          <p className="text-gray-500 dark:text-gray-400 text-sm font-medium mb-1">
                            Permissions
                          </p>
                          <h3 className="text-3xl font-bold text-slate-900 dark:text-white">
                            {
                              permissions.filter((p) => p.status === "PENDING")
                                .length
                            }
                          </h3>
                        </div>
                        <div className="h-10 w-10 rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center">
                          <FontAwesomeIcon icon={faClock} />
                        </div>
                      </div>
                      <p className="text-xs text-gray-500">Pending approval</p>
                      <div className="absolute -bottom-4 -right-4 h-20 w-20 rounded-full bg-purple-500 opacity-5 blur-2xl"></div>
                    </div>

                    <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-6 relative overflow-hidden">
                      <div className="flex justify-between items-start mb-4">
                        <div>
                          <p className="text-gray-500 dark:text-gray-400 text-sm font-medium mb-1">
                            System Status
                          </p>
                          <h3 className="text-xl font-bold text-emerald-600 dark:text-green-400 mt-1">
                            Operational
                          </h3>
                        </div>
                        <div className="h-10 w-10 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-green-400 flex items-center justify-center">
                          <FontAwesomeIcon icon={faMoneyCheckDollar} />
                        </div>
                      </div>
                      <p className="text-xs text-gray-500">ZKTeco Connected</p>
                      <div className="absolute -bottom-4 -right-4 h-20 w-20 rounded-full bg-green-500 opacity-5 blur-2xl"></div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#0E1526] p-4 sm:p-6">
                    <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-4">
                      Quick Leave Review
                    </h3>
                    <div className="space-y-3">
                      {leaves.slice(0, 5).map((leave) => (
                        <div
                          key={leave.id}
                          className="flex flex-wrap justify-between items-center gap-2 p-3 rounded-lg bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 text-sm"
                        >
                          <div>
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {leave.employeeName}
                            </span>
                            <span className="text-gray-500 dark:text-gray-400 block sm:inline sm:ml-3">
                              ({leave.startDate} ➔ {leave.endDate})
                            </span>
                          </div>
                          <span
                            className={`px-2.5 py-1 text-xs rounded-full font-medium ${
                              leave.status === "APPROVED"
                                ? "bg-emerald-500/10 text-emerald-700 dark:text-green-400"
                                : leave.status === "REJECTED"
                                  ? "bg-red-500/10 text-red-700 dark:text-red-400"
                                  : "bg-amber-500/10 text-amber-700 dark:text-yellow-400"
                            }`}
                          >
                            {leave.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  {/* end dark */}
                </div>
              )}

              {activeTab === "employees" && (
                <div>
                  {/* start dark */}
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
                    <div>
                      <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
                        Employees Directory
                      </h1>
                      <p className="text-gray-600 dark:text-gray-400 text-sm">
                        Manage staff records, salaries, and ZKTeco device
                        mapping
                      </p>
                    </div>
                  {/* end dark */}
                    <button
                      onClick={() => {
                        setEditingUser(null);
                        setUserForm({
                          fullName: "",
                          email: "",
                          password: "",
                          baseSalary: "",
                          monthlyLeaveDays: 2,
                          workDaysPerWeek: 5,
                          role: "EMPLOYEE",
                          jobTitle: "",
                          machineId: "",
                          isActive: true,
                        });
                        setShowUserModal(true);
                      }}
                      className="px-4 py-2.5 bg-[#4E82F7] hover:bg-blue-500 text-white rounded-lg text-sm font-semibold flex items-center gap-2 shrink-0"
                    >
                      <FontAwesomeIcon icon={faPlus} /> Add Employee
                    </button>
                  </div>

                  {/* start dark */}
                  <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl overflow-x-auto">
                    <table className="w-full text-left text-sm whitespace-nowrap">
                      <thead className="bg-gray-50 dark:bg-[#070B14] text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-gray-800">
                        <tr>
                          <th className="p-4">ID</th>
                          <th className="p-4">Name</th>
                          <th className="p-4">Email</th>
                          <th className="p-4">Job Title</th>
                          <th className="p-4">Role</th>
                          <th className="p-4">Machine ID</th>
                          <th className="p-4">Salary</th>
                          <th className="p-4">Status</th>
                          <th className="p-4">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
                        {filteredEmployees.map((emp) => (
                          <tr key={emp.id} className="hover:bg-gray-50 dark:hover:bg-white/2">
                            <td className="p-4 text-gray-500 dark:text-gray-400">#{emp.id}</td>
                            <td className="p-4 font-semibold text-slate-900 dark:text-white">
                              {emp.fullName}
                            </td>
                            <td className="p-4 text-gray-700 dark:text-gray-300">{emp.email}</td>
                            <td className="p-4 text-gray-700 dark:text-gray-300">
                              {emp.jobTitle || "-"}
                            </td>
                            <td className="p-4">
                              <span
                                className={`px-2 py-1 rounded-full text-xs font-semibold ${emp.role === "HR" ? "bg-purple-500/15 text-purple-700 dark:text-purple-300" : "bg-blue-500/15 text-blue-700 dark:text-blue-300"}`}
                              >
                                {emp.role}
                              </span>
                            </td>
                            <td className="p-4 text-gray-700 dark:text-gray-300">
                              {emp.machineId || "Not Linked"}
                            </td>
                            <td className="p-4 text-slate-900 dark:text-white font-medium">
                              ${emp.baseSalary}
                            </td>
                            <td className="p-4">
                              <span
                                className={`px-2 py-1 rounded-full text-xs ${emp.isActive ? "bg-emerald-500/15 text-emerald-700 dark:text-green-400" : "bg-red-500/15 text-red-700 dark:text-red-400"}`}
                              >
                                {emp.isActive ? "Active" : "Inactive"}
                              </span>
                            </td>
                  {/* end dark */}
                            <td className="p-4">
                              <button
                                onClick={() => {
                                  setEditingUser(emp);
                                  setUserForm({
                                    fullName: emp.fullName || "",
                                    email: emp.email || "",
                                    password: "",
                                    baseSalary: emp.baseSalary ?? "",
                                    monthlyLeaveDays: emp.monthlyLeaveDays ?? 2,
                                    workDaysPerWeek: emp.workDaysPerWeek ?? 5,
                                    role: emp.role || "EMPLOYEE",
                                    jobTitle: emp.jobTitle || "",
                                    machineId: emp.machineId || "",
                                    isActive: emp.isActive ?? true,
                                  });
                                  setShowUserModal(true);
                                }}
                                className="text-[#4E82F7] hover:underline text-xs flex items-center gap-1"
                              >
                                <FontAwesomeIcon icon={faEdit} /> Edit
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeTab === "attendance" && (
                <div className="space-y-6">
                  {/* start dark */}
                  <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
                    Attendance Monitoring
                  </h1>

                  <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 flex flex-wrap gap-4 items-end">
                    <div className="w-full sm:flex-1 sm:min-w-55">
                      <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">
                        Select Employee
                      </label>
                      <select
                        value={selectedEmpForAtt}
                        onChange={(e) => setSelectedEmpForAtt(e.target.value)}
                        className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-sm text-slate-900 dark:text-white"
                      >
                        {employees.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {emp.fullName}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="w-full sm:w-auto">
                      <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">
                        From
                      </label>
                      <input
                        type="date"
                        value={attFrom}
                        onChange={(e) => setAttFrom(e.target.value)}
                        className="w-full sm:w-auto bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-sm text-slate-900 dark:text-white"
                      />
                    </div>
                    <div className="w-full sm:w-auto">
                      <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">
                        To
                      </label>
                      <input
                        type="date"
                        value={attTo}
                        onChange={(e) => setAttTo(e.target.value)}
                        className="w-full sm:w-auto bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-sm text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>

                  <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6 overflow-x-auto">
                    <table className="w-full text-left text-sm text-gray-600 dark:text-gray-400 whitespace-nowrap">
                      <thead className="bg-gray-50 dark:bg-[#070B14] text-gray-500 uppercase text-xs border-b border-gray-200 dark:border-gray-800">
                        <tr>
                          <th className="p-3">Date</th>
                          <th className="p-3">First Check-In</th>
                          <th className="p-3">Last Check-Out</th>
                          <th className="p-3">Worked Minutes</th>
                          <th className="p-3">Method</th>
                          <th className="p-3">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dailyAttendance.length === 0 ? (
                          <tr>
                            <td
                              colSpan="6"
                              className="p-6 text-center text-gray-500"
                            >
                              No logs found for this period.
                            </td>
                          </tr>
                        ) : (
                          dailyAttendance.map((row, idx) => (
                            <tr key={idx} className="border-b border-gray-200 dark:border-gray-800">
                              <td className="p-3 text-slate-900 dark:text-white">{row.date}</td>
                              <td className="p-3">
                                {row.firstCheckIn
                                  ? new Date(
                                      row.firstCheckIn,
                                    ).toLocaleTimeString()
                                  : "--:--"}
                              </td>
                              <td className="p-3">
                                {row.lastCheckOut
                                  ? new Date(
                                      row.lastCheckOut,
                                    ).toLocaleTimeString()
                                  : "--:--"}
                              </td>
                              <td className="p-3">
                                {row.workedMinutes ?? 0} mins
                              </td>
                              <td className="p-3">
                                {renderAttendanceMethod(
                                  row.date,
                                  row.firstCheckIn,
                                )}
                              </td>
                              <td className="p-3">
                                {row.isLate ? (
                                  <span className="text-orange-600 dark:text-orange-400">
                                    {row.lateMinutes}m Late
                                  </span>
                                ) : (
                                  <span className="text-emerald-600 dark:text-green-400">
                                    On Time
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  {/* end dark */}
                </div>
              )}

              {activeTab === "presence" && (
                <div className="space-y-6">
                  {/* start dark */}
                  <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
                    Wi-Fi Presence
                  </h1>

                  <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 flex flex-wrap gap-4 items-end">
                    <div className="w-full sm:w-auto">
                      <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">
                        Date
                      </label>
                      <input
                        type="date"
                        value={presenceDate}
                        onChange={(e) => setPresenceDate(e.target.value)}
                        className="w-full sm:w-auto bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-sm text-slate-900 dark:text-white"
                      />
                    </div>
                  {/* end dark */}
                    <button
                      onClick={() => fetchPresence(presenceDate)}
                      className="px-4 py-2 rounded-lg text-sm font-medium bg-[#4E82F7]/10 text-[#4E82F7] border border-[#4E82F7]/20 hover:bg-[#4E82F7]/20"
                    >
                      Refresh
                    </button>
                    <p className="text-xs text-gray-500 w-full lg:flex-1 lg:min-w-55">
                      Updates every 30 seconds. "Online" means the phone was
                      seen on the Wi-Fi in the last {PRESENCE_ONLINE_MINUTES}{" "}
                      minutes. Lateness is counted from the earlier of the first
                      Wi-Fi sighting and the punch.
                    </p>
                  </div>

                  {/* start dark */}
                  <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6 overflow-x-auto">
                    <table className="w-full text-left text-sm text-gray-600 dark:text-gray-400 whitespace-nowrap">
                      <thead className="bg-gray-50 dark:bg-[#070B14] text-gray-500 uppercase text-xs border-b border-gray-200 dark:border-gray-800">
                        <tr>
                          <th className="p-3">Employee</th>
                          <th className="p-3">Machine ID</th>
                          <th className="p-3">First Seen on Wi-Fi</th>
                          <th className="p-3">Last Seen</th>
                          <th className="p-3">Wi-Fi Status</th>
                          <th className="p-3">First Check-In</th>
                        </tr>
                      </thead>
                      <tbody>
                        {presenceRows.length === 0 ? (
                          <tr>
                            <td
                              colSpan="6"
                              className="p-6 text-center text-gray-500"
                            >
                              No employees with a Machine ID found.
                            </td>
                          </tr>
                        ) : (
                          presenceRows.map((row) => {
                            const lastSeen = row.lastSeenAt
                              ? new Date(row.lastSeenAt)
                              : null;
                            const online =
                              presenceClock.isToday &&
                              lastSeen &&
                              presenceClock.now - lastSeen.getTime() <
                                PRESENCE_ONLINE_MINUTES * 60000;
                            return (
                              <tr
                                key={row.userId}
                                className="border-b border-gray-200 dark:border-gray-800"
                              >
                                <td className="p-3 text-slate-900 dark:text-white">
                                  {row.employeeName}
                                </td>
                                <td className="p-3">{row.machineId}</td>
                                <td className="p-3">
                                  {row.firstSeenAt
                                    ? new Date(
                                        row.firstSeenAt,
                                      ).toLocaleTimeString()
                                    : "--:--"}
                                </td>
                                <td className="p-3">
                                  {lastSeen
                                    ? lastSeen.toLocaleTimeString()
                                    : "--:--"}
                                </td>
                                <td className="p-3">
                                  {!row.firstSeenAt ? (
                                    <span className="text-gray-400 dark:text-gray-600 text-xs">
                                      Not seen
                                    </span>
                                  ) : online ? (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                                      <FontAwesomeIcon icon={faWifi} /> Online
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-gray-500/10 text-gray-600 dark:text-gray-400 border border-gray-500/20">
                                      Offline
                                    </span>
                                  )}
                                </td>
                                <td className="p-3">
                                  {row.firstCheckIn ? (
                                    <span className="text-slate-900 dark:text-white">
                                      {new Date(
                                        row.firstCheckIn,
                                      ).toLocaleTimeString()}
                                    </span>
                                  ) : row.firstSeenAt ? (
                                    <span className="text-orange-600 dark:text-orange-400">
                                      No punch yet
                                    </span>
                                  ) : (
                                    <span className="text-gray-400 dark:text-gray-600 text-xs">
                                      -
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                  {/* end dark */}
                </div>
              )}

              {activeTab === "leaves" && (
                // start dark
                <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6">
                  <h1 className="text-2xl font-bold text-slate-900 dark:text-white mb-6">
                    Leave Requests Management
                  </h1>
                  <div className="space-y-4">
                    {leaves.length === 0 ? (
                      <p className="text-gray-500 text-sm">
                        No leave requests found.
                      </p>
                    ) : (
                      leaves.map((leave) => (
                        <div
                          key={leave.id}
                          className="p-4 rounded-xl bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 flex flex-col md:flex-row justify-between items-start md:items-center gap-4"
                        >
                          <div>
                            <div className="flex items-center gap-3 mb-1">
                              <span className="font-bold text-slate-900 dark:text-white">
                                {leave.employeeName}
                              </span>
                              <span
                                className={`px-2 py-0.5 text-xs rounded-full font-medium ${
                                  leave.status === "APPROVED"
                                    ? "bg-emerald-500/15 text-emerald-700 dark:text-green-400"
                                    : leave.status === "REJECTED"
                                      ? "bg-red-500/15 text-red-700 dark:text-red-400"
                                      : "bg-amber-500/15 text-amber-700 dark:text-yellow-400"
                                }`}
                              >
                                {leave.status}
                              </span>
                            </div>
                            <p className="text-xs text-gray-500 dark:text-gray-400">
                              Period: {leave.startDate} to {leave.endDate}
                            </p>
                            <p className="text-xs text-gray-700 dark:text-gray-300 mt-1">
                              Reason: {leave.reason}
                            </p>
                          </div>

                          {leave.status === "PENDING" && (
                            <div className="flex flex-wrap items-center gap-2 sm:gap-3 w-full md:w-auto">
                              <input
                                type="text"
                                placeholder="HR notes (optional)"
                                value={hrNotes[leave.id] || ""}
                                onChange={(e) =>
                                  setHrNotes({
                                    ...hrNotes,
                                    [leave.id]: e.target.value,
                                  })
                                }
                                className="flex-1 sm:flex-initial bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                              />
                              <button
                                onClick={() =>
                                  handleLeaveDecision(leave.id, "APPROVED")
                                }
                                className="px-3 py-1.5 bg-emerald-500/15 dark:bg-green-500/20 text-emerald-700 dark:text-green-400 border border-emerald-500/30 rounded-lg text-xs font-semibold hover:bg-emerald-500/25 dark:hover:bg-green-500/30"
                              >
                                Approve
                              </button>
                              <button
                                onClick={() =>
                                  handleLeaveDecision(leave.id, "REJECTED")
                                }
                                className="px-3 py-1.5 bg-red-500/15 dark:bg-red-500/20 text-red-700 dark:text-red-400 border border-red-500/30 rounded-lg text-xs font-semibold hover:bg-red-500/25 dark:hover:bg-red-500/30"
                              >
                                Reject
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
                // end dark
              )}

              {activeTab === "permissions" && (
                // start dark
                <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6">
                  <h1 className="text-2xl font-bold text-slate-900 dark:text-white mb-6">
                    Permission Requests Management
                  </h1>
                  <div className="space-y-4">
                    {permissions.length === 0 ? (
                      <p className="text-gray-500 text-sm">
                        No permission requests found.
                      </p>
                    ) : (
                      permissions.map((perm) => (
                        <div
                          key={perm.id}
                          className="p-4 rounded-xl bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 flex flex-col md:flex-row justify-between items-start md:items-center gap-4"
                        >
                          <div>
                            <div className="flex items-center gap-3 mb-1">
                              <span className="font-bold text-slate-900 dark:text-white">
                                {perm.employeeName}
                              </span>
                              <span
                                className={`px-2 py-0.5 text-xs rounded-full font-medium ${
                                  perm.status === "APPROVED"
                                    ? "bg-emerald-500/15 text-emerald-700 dark:text-green-400"
                                    : perm.status === "REJECTED"
                                      ? "bg-red-500/15 text-red-700 dark:text-red-400"
                                      : "bg-amber-500/15 text-amber-700 dark:text-yellow-400"
                                }`}
                              >
                                {perm.status}
                              </span>
                            </div>
                            <p className="text-xs text-gray-500 dark:text-gray-400">
                              Date: {perm.permissionDate}
                            </p>
                            <p className="text-xs text-gray-700 dark:text-gray-300 mt-1">
                              Reason: {perm.reason}
                            </p>
                          </div>

                          {perm.status === "PENDING" && (
                            <div className="flex flex-wrap items-center gap-2 sm:gap-3 w-full md:w-auto">
                              <input
                                type="text"
                                placeholder="HR notes (optional)"
                                value={hrNotes[perm.id] || ""}
                                onChange={(e) =>
                                  setHrNotes({
                                    ...hrNotes,
                                    [perm.id]: e.target.value,
                                  })
                                }
                                className="flex-1 sm:flex-initial bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                              />
                              <button
                                onClick={() =>
                                  handlePermissionDecision(perm.id, "APPROVED")
                                }
                                className="px-3 py-1.5 bg-emerald-500/15 dark:bg-green-500/20 text-emerald-700 dark:text-green-400 border border-emerald-500/30 rounded-lg text-xs font-semibold hover:bg-emerald-500/25 dark:hover:bg-green-500/30"
                              >
                                Approve
                              </button>
                              <button
                                onClick={() =>
                                  handlePermissionDecision(perm.id, "REJECTED")
                                }
                                className="px-3 py-1.5 bg-red-500/15 dark:bg-red-500/20 text-red-700 dark:text-red-400 border border-red-500/30 rounded-lg text-xs font-semibold hover:bg-red-500/25 dark:hover:bg-red-500/30"
                              >
                                Reject
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
                // end dark
              )}

              {activeTab === "payroll" && (
                // start dark
                <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl p-4 sm:p-6">
                  <h1 className="text-2xl font-bold text-slate-900 dark:text-white mb-6">
                    Payroll & Salary Calculation
                  </h1>
                  <div className="flex flex-wrap gap-4 items-end mb-6">
                    <div className="w-full sm:w-auto">
                      <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">
                        Employee
                      </label>
                      <select
                        value={payrollUser}
                        onChange={(e) => setPayrollUser(e.target.value)}
                        className="w-full sm:w-auto bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-sm text-slate-900 dark:text-white"
                      >
                        {employees.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {emp.fullName}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="w-full sm:w-auto">
                      <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">
                        Month
                      </label>
                      <input
                        type="month"
                        value={payrollMonth}
                        onChange={(e) => setPayrollMonth(e.target.value)}
                        className="w-full sm:w-auto bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-sm text-slate-900 dark:text-white"
                      />
                    </div>
                  {/* end dark */}
                    <button
                      onClick={async () => {
                        try {
                          const res = await api.get(
                            `/api/payroll/salary/${payrollUser}`,
                            { params: { month: payrollMonth } },
                          );
                          setSalaryData(res.data);
                        } catch (err) {
                          showAlert("Failed to calculate salary", true);
                        }
                      }}
                      className="w-full sm:w-auto px-4 py-2 bg-[#4E82F7] text-white rounded-lg text-sm font-medium"
                    >
                      Calculate Salary
                    </button>
                  </div>

                  {salaryData && (
                    // start dark
                    <div className="p-4 sm:p-6 rounded-xl bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                      <div>
                        <p className="text-xs text-gray-500 dark:text-gray-400">Base Salary</p>
                        <p className="text-lg font-bold text-slate-900 dark:text-white">
                          ${salaryData.baseSalary}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-gray-500 dark:text-gray-400">Daily Rate</p>
                        <p className="text-lg font-bold text-slate-900 dark:text-white">
                          ${salaryData.dailyRate}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-gray-500 dark:text-gray-400">Total Bonuses</p>
                        <p className="text-lg font-bold text-emerald-600 dark:text-green-400">
                          +${salaryData.totalBonuses}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-gray-500 dark:text-gray-400">Net Salary</p>
                        <p className="text-xl font-bold text-[#4E82F7]">
                          ${salaryData.netSalary}
                        </p>
                      </div>
                    </div>
                    // end dark
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </main>

      {showUserModal && (
        // start dark
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 overflow-y-auto">
          <div className="bg-white dark:bg-[#0E1526] border border-gray-200 dark:border-gray-800 rounded-xl w-full max-w-lg p-5 sm:p-6 my-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                {editingUser ? "Edit Employee" : "Add New Employee"}
              </h3>
              <button
                onClick={() => setShowUserModal(false)}
                className="text-gray-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white"
              >
                <FontAwesomeIcon icon={faXmark} />
              </button>
            </div>
            <form onSubmit={handleSaveUser} className="space-y-4 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-gray-500 dark:text-gray-400 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={userForm.fullName}
                    onChange={(e) =>
                      setUserForm({ ...userForm, fullName: e.target.value })
                    }
                    className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-gray-500 dark:text-gray-400 mb-1">Job Title</label>
                  <input
                    type="text"
                    value={userForm.jobTitle}
                    onChange={(e) =>
                      setUserForm({ ...userForm, jobTitle: e.target.value })
                    }
                    className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {editingUser && (
                <div>
                  <label className="block text-gray-500 dark:text-gray-400 mb-1">
                    Reset Password (optional, min 8 chars)
                  </label>
                  <input
                    type="password"
                    minLength={8}
                    placeholder="Leave blank to keep current password"
                    value={userForm.password}
                    onChange={(e) =>
                      setUserForm({ ...userForm, password: e.target.value })
                    }
                    className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-slate-900 dark:text-white"
                  />
                </div>
              )}

              {!editingUser && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-gray-500 dark:text-gray-400 mb-1">Email</label>
                    <input
                      type="email"
                      required
                      value={userForm.email}
                      onChange={(e) =>
                        setUserForm({ ...userForm, email: e.target.value })
                      }
                      className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-500 dark:text-gray-400 mb-1">Password</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={userForm.password}
                      onChange={(e) =>
                        setUserForm({ ...userForm, password: e.target.value })
                      }
                      className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-slate-900 dark:text-white"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-gray-500 dark:text-gray-400 mb-1">
                    Base Salary
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={userForm.baseSalary}
                    onChange={(e) =>
                      setUserForm({ ...userForm, baseSalary: e.target.value })
                    }
                    className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-gray-500 dark:text-gray-400 mb-1">
                    Monthly Leaves
                  </label>
                  <input
                    type="number"
                    required
                    value={userForm.monthlyLeaveDays}
                    onChange={(e) =>
                      setUserForm({
                        ...userForm,
                        monthlyLeaveDays: e.target.value,
                      })
                    }
                    className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-gray-500 dark:text-gray-400 mb-1">
                    Work Days/Wk
                  </label>
                  <input
                    type="number"
                    required
                    value={userForm.workDaysPerWeek}
                    onChange={(e) =>
                      setUserForm({
                        ...userForm,
                        workDaysPerWeek: e.target.value,
                      })
                    }
                    className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-gray-500 dark:text-gray-400 mb-1">Role</label>
                  <select
                    value={userForm.role}
                    onChange={(e) =>
                      setUserForm({ ...userForm, role: e.target.value })
                    }
                    className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-slate-900 dark:text-white"
                  >
                    <option value="EMPLOYEE">EMPLOYEE</option>
                    <option value="HR">HR</option>
                  </select>
                </div>
                <div>
                  <label className="block text-gray-500 dark:text-gray-400 mb-1">
                    Machine ID (ZKTeco)
                  </label>
                  <input
                    type="text"
                    value={userForm.machineId}
                    onChange={(e) =>
                      setUserForm({ ...userForm, machineId: e.target.value })
                    }
                    className="w-full bg-gray-50 dark:bg-[#070B14] border border-gray-200 dark:border-gray-800 rounded-lg px-3 py-2 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => setShowUserModal(false)}
                  className="px-4 py-2 bg-gray-200 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#4E82F7] text-white rounded-lg font-semibold"
                >
                  Save Employee
                </button>
              </div>
            </form>
          </div>
        </div>
        // end dark
      )}
    </div>
  );
};

export default HRDashboard;
//! Windows Job Object binding hosted services to the daemon so unexpected daemon termination reaps child trees.

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: i32 = 9;

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(lp_job_attributes: *const c_void, lp_name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            h_job: *mut c_void,
            job_object_information_class: i32,
            lp_job_object_information: *const c_void,
            cb_job_object_information_length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(h_job: *mut c_void, h_process: *mut c_void) -> i32;
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtResumeProcess(process_handle: *mut c_void) -> i32;
    }

    pub struct Job(OwnedHandle);

    // SAFETY: `OwnedHandle` owns a Win32 kernel handle which is safe to pass across threads.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn new() -> anyhow::Result<Self> {
            // SAFETY: null security attributes and anonymous name create an un-inheritable private Job Object.
            let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if raw.is_null() {
                return Err(std::io::Error::last_os_error()).map_err(Into::into);
            }
            // SAFETY: `raw` is a newly created valid kernel handle owned exclusively by this wrapper.
            let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
            let mut info = JobObjectExtendedLimitInformation::default();
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: `info` matches `JOBOBJECT_EXTENDED_LIMIT_INFORMATION` layout and exact struct size.
            let ok = unsafe {
                SetInformationJobObject(
                    handle.as_raw_handle(),
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    std::ptr::addr_of!(info).cast(),
                    size_of::<JobObjectExtendedLimitInformation>() as u32,
                )
            };
            if ok == 0 {
                return Err(std::io::Error::last_os_error()).map_err(Into::into);
            }
            Ok(Self(handle))
        }

        fn assign(&self, child: &tokio::process::Child) -> anyhow::Result<()> {
            let Some(raw) = child.raw_handle() else {
                anyhow::bail!("hosted child process already exited before job assignment");
            };
            // SAFETY: `self.0` is a valid Job Object and `raw` is the live process handle borrowed from `Child`.
            let ok = unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), raw) };
            if ok == 0 {
                return Err(std::io::Error::last_os_error()).map_err(Into::into);
            }
            Ok(())
        }

        pub fn assign_and_resume(&self, child: &tokio::process::Child) -> anyhow::Result<()> {
            let Some(raw) = child.raw_handle() else {
                anyhow::bail!("hosted child process already exited before job assignment");
            };
            self.assign(child)?;
            // SAFETY: `raw` is a valid live Win32 process handle spawned with CREATE_SUSPENDED.
            let status = unsafe { NtResumeProcess(raw) };
            if status < 0 {
                anyhow::bail!("NtResumeProcess failed with NTSTATUS 0x{:08x}", status as u32);
            }
            Ok(())
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub struct Job;

    impl Job {
        pub fn new() -> anyhow::Result<Self> {
            Ok(Self)
        }

        pub fn assign_and_resume(&self, _child: &tokio::process::Child) -> anyhow::Result<()> {
            Ok(())
        }
    }
}

pub use imp::Job;

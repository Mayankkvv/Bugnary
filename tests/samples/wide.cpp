#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <vector>
using namespace std;

long long adjust(vector<long long>& data, long long n) {
    for (auto& x : data) x += n;
    data.push_back(data[0]);
    swap(data[0], data[1]);
    long long best = 0;
    for (const auto& x : data) best = max(best, abs(x));
    return min(best, 9223372036854775807LL);
}

int main() {
    long long seed = 9007199254740993LL, delta = 2;
    vector<long long> a{seed, -seed};
    for (long long i = 0; i < a.size(); i += 1) a[i] += 0;
    long long answer = adjust(a, delta);
    cout << answer << ' ' << a[0] << ' ' << a.back() << '\n';
}

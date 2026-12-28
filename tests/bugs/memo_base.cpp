#include <iostream>
#include <vector>
using namespace std;

int fib(int n, vector<int>& cache) {
    if (cache[n] >= 0) return cache[n];
    if (n == 0) cache[n] = 0;
    else if (n == 1) cache[n] = 2; // Bug: F(1) should be 1.
    else {
        int left = fib(n - 1, cache);
        int right = fib(n - 2, cache);
        cache[n] = left + right;
    }
    return cache[n];
}
int main() {
    vector<int> memo(6, -1);
    int result = fib(5, memo);
    int answer = memo[5];
    cout << result << ' ' << answer << '\n';
}
